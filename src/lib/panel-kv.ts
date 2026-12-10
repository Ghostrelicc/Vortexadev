// Client-side helper for the server-backed KV store at /api/panel/kv/:key.
//
// Bug 6 (browser-only node registry): the node fleet + account-node scopes
// used to live only in localStorage. Every admin browser had its own private
// copy of the fleet — including bearer secrets and TLS pins — and clearing
// browser data wiped the whole registry. This module lets the stores mirror
// their state to the panel server so it survives across admins, restarts,
// and browsers.
//
// Phase 1: same shape on the server as on the client (JSON blob). Phase 3
// will move secrets server-only and redact them from these responses.

import { acquireReadSlot } from "./request-gate";

const BASE = "/api/panel/kv/";
const KV_READ_TIMEOUT_MS = 10_000;

// Request coalescing.
//
// Every store polls its own key independently, so a panel with a large fleet
// fired dozens of parallel /api/panel/kv/* requests per second. The browser
// only opens ~6 connections per origin, so the rest queue and each one is
// reported as ~1 s even though the server answers in a few ms. We now share
// one in-flight request per key and reuse its result for a short window.
const READ_TTL_MS = 1_000;
const reads = new Map<string, { at: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

/** Fetch a value from the server. Returns null when the key is unset OR the
 *  server is unreachable / rejects the request (unauthenticated preview, etc.)
 *  — callers should fall back to their local snapshot in that case rather
 *  than treating the panel as empty. */
export async function kvGet<T>(key: string): Promise<T | null> {
  if (typeof fetch === "undefined") return null;
  const hit = reads.get(key);
  if (hit && Date.now() - hit.at < READ_TTL_MS) return hit.value as T | null;
  const pending = inflight.get(key);
  if (pending) return (await pending) as T | null;
  const p = enqueue(key).then((v) => {
    reads.set(key, { at: Date.now(), value: v });
    return v;
  }).finally(() => { inflight.delete(key); });
  inflight.set(key, p as Promise<unknown>);
  return (await p) as T | null;
}

// ── Micro-batching ──────────────────────────────────────────────────────────
// Reads issued within the same tick are answered by ONE /api/panel/kv-batch
// request. Each individual key request cost a full CDN round trip (~600 ms
// observed on a remote panel) even though the server answered in a few ms.
const BATCH_WINDOW_MS = 15;
let queue: { key: string; resolve: (v: unknown) => void }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
/** Last ETag per key-set, so an unchanged answer costs a 304 with no body. */
const etags = new Map<string, { etag: string; values: Record<string, unknown> }>();

function enqueue(key: string): Promise<unknown> {
  return new Promise((resolve) => {
    queue.push({ key, resolve });
    if (timer) return;
    timer = setTimeout(() => {
      const batch = queue;
      queue = [];
      timer = null;
      void runBatch(batch);
    }, BATCH_WINDOW_MS);
  });
}

async function runBatch(batch: { key: string; resolve: (v: unknown) => void }[]) {
  const keys = [...new Set(batch.map((b) => b.key))];
  // A single key is not worth the extra query-string round trip shape; the
  // per-key route already has a server cache.
  if (keys.length === 1) {
    const v = await fetchKey(keys[0]);
    for (const b of batch) b.resolve(v);
    return;
  }
  const sig = keys.slice().sort().join(",");
  try {
    const prev = etags.get(sig);
    const res = await readWithTimeout(
      `/api/panel/kv-batch?keys=${encodeURIComponent(keys.join(","))}`,
      { headers: { accept: "application/json", ...(prev ? { "if-none-match": prev.etag } : {}) } },
    );
    if (res.status === 304 && prev) {
      for (const b of batch) b.resolve(prev.values[b.key] ?? null);
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = (await res.json()) as { ok?: boolean; values?: Record<string, unknown> };
    const values = (j && j.ok && j.values) || {};
    const etag = res.headers.get("etag");
    if (etag) etags.set(sig, { etag, values });
    for (const b of batch) b.resolve(values[b.key] ?? null);
  } catch (error) {
    // The server was already too slow for this background read. Retrying every
    // key immediately would recreate the burst that filled the browser queue.
    if (error instanceof DOMException && error.name === "AbortError") {
      for (const b of batch) b.resolve(null);
      return;
    }
    // Fall back to the per-key route so an older server (or a transient
    // failure) never leaves stores without data.
    await Promise.all(
      keys.map(async (k) => {
        const v = await fetchKey(k);
        for (const b of batch) if (b.key === k) b.resolve(v);
      }),
    );
  }
}

async function fetchKey<T>(key: string): Promise<T | null> {
  try {
    const res = await readWithTimeout(BASE + encodeURIComponent(key));
    if (!res.ok) return null;
    const j = (await res.json()) as { ok?: boolean; value?: T };
    return j && j.ok && j.value !== undefined ? (j.value as T) : null;
  } catch { return null; }
}

/** A stuck KV read must not hold a normal read slot for minutes. The timeout
 * starts only after the shared gate admits it, so queueing time never turns
 * into a false network failure. */
async function readWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const release = await acquireReadSlot();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), KV_READ_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      method: "GET",
      credentials: "same-origin",
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
    release();
  }
}

/** Best-effort write. Silent failure by design: the caller has already
 *  persisted to localStorage synchronously, so a server failure means the
 *  admin's next reload rehydrates from localStorage instead of the server. */
/**
 * Read that distinguishes "the server says this key is unset" from "the server
 * did not answer".
 *
 * `kvGet` collapses both into `null`, which is unsafe for any store that
 * mirrors a whole map: on a failed read the caller concludes the panel is
 * empty and uploads its own (possibly stale or fresh-browser) snapshot,
 * silently destroying everyone else's entries. Anything that WRITES a full map
 * must use this, and must refuse to write when `reachable` is false.
 *
 * Deliberately bypasses the read cache and the batch path: correctness of a
 * write beats one saved round trip.
 */
export async function kvGetStatus<T>(
  key: string,
): Promise<{ reachable: boolean; value: T | null }> {
  if (typeof fetch === "undefined") return { reachable: false, value: null };
  try {
    const res = await readWithTimeout(BASE + encodeURIComponent(key), {
      headers: { accept: "application/json", "cache-control": "no-cache" },
    });
    if (!res.ok) return { reachable: false, value: null };
    const j = (await res.json()) as { ok?: boolean; value?: T };
    if (!j || j.ok !== true) return { reachable: false, value: null };
    return { reachable: true, value: j.value === undefined ? null : (j.value as T) };
  } catch {
    return { reachable: false, value: null };
  }
}

export async function kvPut<T>(key: string, value: T): Promise<boolean> {
  if (typeof fetch === "undefined") return false;
  // A local write must win over any cached read.
  reads.set(key, { at: Date.now(), value });
  try {
    const res = await fetch(BASE + encodeURIComponent(key), {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value }),
    });
    return res.ok;
  } catch { return false; }
}


/** Send only changed entries of a map key; the panel merges them in a queue. */
export async function kvPatch<T extends Record<string, unknown>>(
  key: string,
  patch: Record<string, unknown>,
  remove: string[] = [],
): Promise<T | null> {
  if (typeof fetch === "undefined") return null;
  try {
    const res = await fetch(BASE + encodeURIComponent(key), {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ patch, remove }),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { value?: T };
    if (j?.value) reads.set(key, { at: Date.now(), value: j.value });
    return j?.value ?? null;
  } catch { return null; }
}
