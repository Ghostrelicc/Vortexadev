// Durable mirror for every browser-held panel store.
//
// Problem: most admin stores (regions, plans, hosts, routing, aliases,
// providers, invoice splits, zivpn config, currency/timezone settings, …)
// kept their state ONLY in the admin's localStorage. A panel restart was
// survivable, but a browser wipe, a second admin, a restore from backup, or
// a migration to a new VPS all came up empty — even though the server-side
// state file (panel-state.json / SQLite) was intact.
//
// Fix: mirror every panel-namespaced localStorage key into the same durable
// server store used by usage ledgers, through one bulk endpoint
// (/api/panel/state). On boot we hydrate the browser FROM the server, then
// every subsequent localStorage write is pushed back (debounced). Reads stay
// synchronous, so no store had to change.

import {
  enforceInstallIdentity,
  installReloadPending,
  installServerBackedStorage,
  onPanelStorageWrite,
  panelStorageProxied,
} from "./panel-storage";
import { CONFIG_KEYS, isConfigKey } from "./panel-config-keys";
import { subscribeRealtime as subscribeRealtimeClient } from "./realtime-client";
import { acquireReadSlot } from "./request-gate";

// PROMPT.md §10: `/api/panel/state` (one JSON document holding every store)
// is gone. Each store now has its own relational table behind this endpoint,
// and the 8 s poll asks for per-key revisions first — a few hundred bytes —
// then fetches ONLY the stores whose revision actually moved.
const ENDPOINT = "/api/v2/panel-state";

// PROMPT-CONFIG-SPLIT.md §3 — Tier A ("config") lives behind its own endpoint
// and its own revisions, so a live Tier B write never drags config along.
const CONFIG_ENDPOINT = "/api/panel/config";

/** Only keys in the panel's own namespaces are mirrored. */
const PREFIXES = ["grvpn.", "gr.", "panel.", "user.", "autoscript_"];

/** Volatile / device-local keys that must NOT be shared across browsers. */
const EXCLUDE = new Set<string>([
  "gr.user.presence.v1",
  "gr.user.presence.v2",
  "theme",
  // Device-local freshness stamp (touched every 30 s); never server data.
  "grvpn.localStamp.v1",
  // Values this browser derives for its own display or bookkeeping. They are
  // never sent to the server: the server computes its own figures.
  "gr.fleet.history.last.v2",
  "gr.user.activity.v1",
  "grvpn.nodes.events.seen.v1",
  "grvpn.bench.lastBootAt",
  "grvpn.uptime.baseline",
]);

/** High-churn / unbounded / purely-ephemeral keys. These stay in the browser
 *  and are NEVER round-tripped to the server: mirroring them meant a live
 *  speedtest dot stream was PUT every few seconds and re-broadcast to every
 *  other tab on the 8 s poll. */
const NOT_DURABLE_PREFIXES = ["grvpn.nodeSpeed.v2.", "grvpn.nodeSpeedHist.v2.", "gr.ui.snapshot."];

/** Keys with their own dedicated sync path (nodes-store, scope store). */
const OWNED_ELSEWHERE = new Set<string>([
  "grvpn.nodes.v1",
  "grvpn.accountNodeScope.v1",
]);

/** Fired on `window` after server state has been written into localStorage. */
export const PANEL_MIRROR_HYDRATED = "grvpn:panel-mirror-hydrated";

/** Fired on `window` on every later background refresh that changed a key. */
export const PANEL_MIRROR_SYNCED = "grvpn:panel-mirror-synced";

/** How often the browser re-pulls the live (Tier B) stores, so a change made
 *  by another admin (or by the server itself) shows up without a reload. */
const POLL_MS = 8_000;

/** No-SSE safety net for Tier A. Config changes a handful of times a month,
 *  so minutes-scale propagation is correct — never the 8 s Tier B cadence. */
const CONFIG_POLL_MS = 5 * 60_000;

function inPanelNamespace(key: string): boolean {
  if (EXCLUDE.has(key) || OWNED_ELSEWHERE.has(key)) return false;
  if (NOT_DURABLE_PREFIXES.some((p) => key.startsWith(p))) return false;
  return PREFIXES.some((p) => key.startsWith(p));
}

/** Tier B — live stores, polled. Config keys are explicitly NOT part of it. */
export function isMirroredKey(key: string): boolean {
  return inPanelNamespace(key) && !isConfigKey(key);
}

/** Tier A — boot-once config. */
export function isConfigMirroredKey(key: string): boolean {
  return inPanelNamespace(key) && isConfigKey(key);
}

type Snapshot = Record<string, string>;

let installed = false;
let hydrated = false;
let attempts = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let configPollTimer: ReturnType<typeof setInterval> | null = null;
let configWatchStarted = false;
const dirty = new Set<string>();
const dirtyConfig = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** A boot hydrate already on the wire. Every extra caller (router bootstrap,
 *  app shell mount, retry ladder) awaits THIS one instead of firing another
 *  full-snapshot request — duplicate hydrates were what filled the request
 *  gate and left every other API call "(pending)" for ~40 s after login. */
let bootInFlight: Promise<void> | null = null;
/** Retry already scheduled — never stack ladders. */
let retryTimer: ReturnType<typeof setTimeout> | null = null;
/** A background poll pass already running; skip the tick instead of piling on. */
let pollInFlight = false;

/** Hard ceiling for a single panel-state/config read. Without it a stalled
 *  request holds a client gate slot indefinitely. */
const FETCH_TIMEOUT_MS = 15_000;

/** fetch() with a timeout, so no single read can stay pending forever. */
async function fetchWithTimeout(
  url: string,
  { ms = FETCH_TIMEOUT_MS, lowPriority = false }: { ms?: number; lowPriority?: boolean } = {},
): Promise<Response> {
  const release = await acquireReadSlot(lowPriority);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
    release();
  }
}

/** True once the server snapshot has been applied to this browser. Until
 *  then the panel has no state and must not render stores as "empty". */
export function isPanelMirrorHydrated(): boolean {
  return hydrated;
}

function localSnapshot(pred: (k: string) => boolean = isMirroredKey): Snapshot {
  const out: Snapshot = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !pred(k)) continue;
      const v = localStorage.getItem(k);
      if (v != null) out[k] = v;
    }
  } catch { /* storage disabled */ }
  return out;
}

// Last value this tab pushed to — or pulled from — the server, per key. Used
// to drop keys from a PUT body whose content the server demonstrably already
// holds. `undefined` means "never synced", which always pushes.
const lastSynced = new Map<string, string | null>();

// ---------------------------------------------------------------------------
// Unsent saves survive a closed tab or a panel restart.
//
// Each edited store is remembered with the server revision the edit was based
// on until the server confirms it. On the next boot the browser keeps its own
// edited copy (instead of letting the hydrate overwrite it) and re-sends it
// against that SAME revision: if nobody changed the store meanwhile the edit
// lands, otherwise the fence refuses it and the server copy is shown. Kept
// outside the panel namespaces, so it is never mirrored to the server.
// ---------------------------------------------------------------------------
const PENDING_KEY = "panelPendingSaves.v1";
type Pending = Record<string, number | null>;

function readPending(): Pending {
  try {
    const raw = window.localStorage.getItem(PENDING_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Pending) : {};
  } catch {
    return {};
  }
}

let pending: Pending = typeof window !== "undefined" ? readPending() : {};
/** Saves left unsent by the PREVIOUS page load (read before anything writes). */
const carriedPending: Pending = { ...pending };

function writePending(): void {
  try {
    if (Object.keys(pending).length) window.localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    else window.localStorage.removeItem(PENDING_KEY);
  } catch { /* storage full/disabled */ }
}

function notePending(key: string): void {
  if (key in pending) return;
  const revs = isConfigMirroredKey(key) ? lastConfigRevs : lastRevs;
  pending[key] = typeof revs[key] === "number" ? revs[key]! : null;
  writePending();
}

function clearPending(keys: string[]): void {
  let touched = false;
  for (const k of keys) if (k in pending) { delete pending[k]; touched = true; }
  if (touched) writePending();
}

/** Boot: keep this browser's unsent edits for `pred` keys and queue them
 *  against the revision they were based on. Removes them from `remote`. */
function restoreCarriedPending(remote: Snapshot, revStore: Record<string, number>, pred: (k: string) => boolean): void {
  for (const [k, rev] of Object.entries(carriedPending)) {
    if (!pred(k)) continue;
    delete carriedPending[k];
    delete remote[k];
    if (typeof rev === "number") revStore[k] = rev;
    else delete revStore[k];
    pending[k] = rev;
    (isConfigMirroredKey(k) ? dirtyConfig : dirty).add(k);
  }
  writePending();
}

/** One save at a time per endpoint: every save carries the revision it is
 *  based on, so two overlapping saves of the same store would fence each
 *  other out. */
const pushChains = new Map<string, Promise<unknown>>();

/** Backoff for saves that could not reach the server (panel restarting,
 *  network blip). The change stays queued until the server confirms it. */
let retryDelayMs = 0;
let pushRetryTimer: ReturnType<typeof setTimeout> | null = null;

function requeue(endpoint: string, keys: string[]): void {
  const target = endpoint === CONFIG_ENDPOINT ? dirtyConfig : dirty;
  for (const k of keys) target.add(k);
  retryDelayMs = Math.min(30_000, retryDelayMs ? retryDelayMs * 2 : 1_000);
  if (pushRetryTimer) return;
  pushRetryTimer = setTimeout(() => {
    pushRetryTimer = null;
    scheduleFlush();
  }, retryDelayMs);
}

function pushTo(
  endpoint: string,
  revStore: Record<string, number>,
  entries: Snapshot,
  removed: string[] = [],
): Promise<boolean> {
  if (!Object.keys(entries).length && !removed.length) return Promise.resolve(true);
  const prev = pushChains.get(endpoint) ?? Promise.resolve();
  const run = prev.then(() => sendPush(endpoint, revStore, entries, removed));
  pushChains.set(endpoint, run.catch(() => undefined));
  return run;
}

async function sendPush(
  endpoint: string,
  revStore: Record<string, number>,
  entries: Snapshot,
  removed: string[],
): Promise<boolean> {
  const keys = [...Object.keys(entries), ...removed];
  // The revision this browser last saw for each store. The server refuses a
  // save based on an older revision, so a stale tab or a brand-new browser
  // can never overwrite (or delete) data it has not loaded.
  const base: Record<string, number> = {};
  for (const k of keys) if (typeof revStore[k] === "number") base[k] = revStore[k]!;
  try {
    const body = JSON.stringify({ entries, removed, base });
    const res = await fetch(endpoint, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body,
      // Let a save started while the tab closes still reach the server.
      keepalive: body.length < 60_000,
    });
    if (!res.ok) {
      // 5xx / 503 "restarting": keep the change and try again. 4xx (signed
      // out, forbidden) is not retried - it would never succeed.
      if (res.status >= 500 || res.status === 408 || res.status === 429) requeue(endpoint, keys);
      return false;
    }
    retryDelayMs = 0;
    // Confirmed (stored or refused in favour of the newer server copy).
    clearPending(keys);
    let j: { revs?: Record<string, number>; rejected?: string[]; current?: Snapshot } = {};
    try { j = (await res.json()) as typeof j; } catch { /* body is optional */ }
    const rejected = new Set(Array.isArray(j?.rejected) ? j.rejected : []);
    for (const [k, v] of Object.entries(entries)) if (!rejected.has(k)) lastSynced.set(k, v);
    for (const k of removed) if (!rejected.has(k)) lastSynced.set(k, null);
    // Adopt the revisions our own write produced so the next poll does not
    // pull those stores straight back down again.
    if (j?.revs) Object.assign(revStore, j.revs);
    if (rejected.size && j?.current && typeof j.current === "object") {
      // The server holds a newer copy this tab never saw: show that instead
      // of overwriting it.
      const pred = endpoint === CONFIG_ENDPOINT ? isConfigMirroredKey : isMirroredKey;
      const changed = applyRemote(j.current, localSnapshot(pred), pred);
      if (changed) {
        try { window.dispatchEvent(new CustomEvent(PANEL_MIRROR_SYNCED, { detail: { changed } })); } catch { /* older browsers */ }
      }
    }
    return true;
  } catch {
    requeue(endpoint, keys);
    return false;
  }
}

/** Tier B push. */
async function pushEntries(entries: Snapshot, removed: string[] = []): Promise<boolean> {
  return pushTo(ENDPOINT, lastRevs, entries, removed);
}

/** Tier A push. The local copy is already correct, so no re-fetch follows. */
async function pushConfigEntries(entries: Snapshot, removed: string[] = []): Promise<boolean> {
  return pushTo(CONFIG_ENDPOINT, lastConfigRevs, entries, removed);
}

function drain(keys: Set<string>): { entries: Snapshot; removed: string[] } {
  const entries: Snapshot = {};
  const removed: string[] = [];
  for (const k of keys) {
    const v = (() => { try { return localStorage.getItem(k); } catch { return null; } })();
    // Drop keys whose content the server already holds: a store can be marked
    // dirty by a rewrite that produced an identical value (rehydrate, merge,
    // re-serialise), and those used to travel as full PUT bodies.
    if (lastSynced.has(k) && lastSynced.get(k) === v) { clearPending([k]); continue; }
    if (v == null) removed.push(k); else entries[k] = v;
  }
  keys.clear();
  return { entries, removed };
}

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!hydrated) return;
    if (dirty.size) {
      const { entries, removed } = drain(dirty);
      void pushEntries(entries, removed);
    }
    if (dirtyConfig.size) {
      const { entries, removed } = drain(dirtyConfig);
      void pushConfigEntries(entries, removed);
    }
  }, 100);
  (flushTimer as unknown as { unref?: () => void }).unref?.();
}

function markDirty(key: string): void {
  if (isConfigMirroredKey(key)) dirtyConfig.add(key);
  else if (isMirroredKey(key)) dirty.add(key);
  else return;
  // Only real edits made after the server copy loaded are remembered across
  // reloads; pre-hydrate default writes are always replaced by the server.
  if (hydrated) notePending(key);
  scheduleFlush();
}


/** Wrap localStorage so every panel write is queued for the server. */
function installWriteHook(): void {
  if (installed || typeof localStorage === "undefined") return;
  installed = true;
  // The storage proxy reports every write itself; patching setItem on it
  // would never be reached (see onPanelStorageWrite).
  if (panelStorageProxied()) {
    onPanelStorageWrite(markDirty);
    return;
  }
  const proto = Object.getPrototypeOf(localStorage) as Storage;
  const setItem = proto.setItem;
  const removeItem = proto.removeItem;
  try {
    Object.defineProperty(localStorage, "setItem", {
      configurable: true,
      value(key: string, value: string) { setItem.call(this, key, value); markDirty(key); },
    });
    Object.defineProperty(localStorage, "removeItem", {
      configurable: true,
      value(key: string) { removeItem.call(this, key); markDirty(key); },
    });
  } catch { /* locked-down browser: hydration still works */ }
}

/** Per-store revisions this tab has already applied. */
const lastRevs: Record<string, number> = {};

/** Tier A revisions, tracked separately so the two tiers never interfere. */
const lastConfigRevs: Record<string, number> = {};

/** Full hydrate: every store this admin can see, once, on boot. */
async function fetchAll(): Promise<Snapshot | null> {
  try {
    const res = await fetchWithTimeout(ENDPOINT);
    if (!res.ok) return null;
    const j = (await res.json()) as { ok?: boolean; entries?: Snapshot; revs?: Record<string, number> };
    if (!j?.ok) return null;
    if (j.revs) Object.assign(lastRevs, j.revs);
    return j.entries && typeof j.entries === "object" ? j.entries : {};
  } catch { /* offline / unauth */ }
  return null;
}

/** Background refresh: revisions first, then only the stores that moved. */
async function fetchChanged(): Promise<Snapshot | "unchanged" | null> {
  try {
    const res = await fetchWithTimeout(`${ENDPOINT}?revs=1`, { lowPriority: true });
    if (!res.ok) return null;
    const j = (await res.json()) as { ok?: boolean; revs?: Record<string, number> };
    if (!j?.ok || !j.revs) return null;

    const stale = Object.keys(j.revs).filter((k) => lastRevs[k] !== j.revs![k]);
    if (!stale.length) return "unchanged";

    const hit = await fetchWithTimeout(`${ENDPOINT}?keys=${encodeURIComponent(stale.join(","))}`, { lowPriority: true });
    if (!hit.ok) return null;
    const payload = (await hit.json()) as { ok?: boolean; entries?: Snapshot };
    if (!payload?.ok || !payload.entries) return null;
    for (const k of stale) lastRevs[k] = j.revs[k]!;
    return payload.entries;
  } catch { /* offline / unauth */ }
  return null;
}

/** Write the server's values into this browser and notify listeners. */
function applyRemote(
  remote: Snapshot,
  local: Snapshot,
  pred: (k: string) => boolean = isMirroredKey,
): number {
  let changed = 0;
  for (const [k, v] of Object.entries(remote)) {
    if (!pred(k)) continue;
    // Whatever the server just handed us is, by definition, what it holds.
    lastSynced.set(k, v);
    if (local[k] === v) continue;
    try {
      localStorage.setItem(k, v);
      changed++;
      window.dispatchEvent(new StorageEvent("storage", { key: k, newValue: v }));
    } catch { /* quota */ }
  }
  return changed;
}

/** Background refresh: keeps every open panel tab in step with the server. */
function startPolling(): void {
  if (pollTimer || typeof window === "undefined") return;
  pollTimer = setInterval(() => {
    if (document.visibilityState === "hidden") return;
    // A slow pass must never stack: without this an 8 s cadence against a
    // 40 s response builds a queue of identical reads that starves every
    // other panel request.
    if (pollInFlight) return;
    pollInFlight = true;
    void (async () => {
      try {
      const remote = await fetchChanged();
      if (!remote || remote === "unchanged") return;
      // Never clobber writes that have not reached the server yet.
      const local = localSnapshot();
      for (const k of dirty) delete remote[k];
      const changed = applyRemote(remote, local);
      if (changed) {
        try { window.dispatchEvent(new CustomEvent(PANEL_MIRROR_SYNCED, { detail: { changed } })); } catch { /* older browsers */ }
      }
      } finally {
        pollInFlight = false;
      }
    })();
  }, POLL_MS);
  (pollTimer as unknown as { unref?: () => void }).unref?.();
}

// ---------------------------------------------------------------------------
// Tier A — config: hydrate once, refresh on `config.changed`, slow safety net.
// ---------------------------------------------------------------------------

/** Fetch config keys (all of them, or just the ones whose rev moved). */
async function fetchConfig(keys?: string[]): Promise<Snapshot | null> {
  try {
    const qs = keys?.length ? `?keys=${encodeURIComponent(keys.join(","))}` : "";
    const res = await fetchWithTimeout(`${CONFIG_ENDPOINT}${qs}`);
    if (!res.ok) return null;
    const j = (await res.json()) as { ok?: boolean; entries?: Snapshot; revs?: Record<string, number> };
    if (!j?.ok) return null;
    if (j.revs) Object.assign(lastConfigRevs, j.revs);
    return j.entries && typeof j.entries === "object" ? j.entries : {};
  } catch { /* offline / unauth */ }
  return null;
}

/** Apply a config payload to this browser and announce it exactly like the
 *  poll used to, so no screen needs to know the transport changed. */
function applyConfig(remote: Snapshot | null): number {
  if (!remote) return 0;
  const local = localSnapshot(isConfigMirroredKey);
  for (const k of dirtyConfig) delete remote[k];
  const changed = applyRemote(remote, local, isConfigMirroredKey);
  if (changed) {
    try { window.dispatchEvent(new CustomEvent(PANEL_MIRROR_SYNCED, { detail: { changed } })); } catch { /* older browsers */ }
  }
  return changed;
}

/** Revision check, used only by the no-SSE safety net. */
async function refreshConfigIfStale(): Promise<void> {
  try {
    const res = await fetchWithTimeout(`${CONFIG_ENDPOINT}?revs=1`, { lowPriority: true });
    if (!res.ok) return;
    const j = (await res.json()) as { ok?: boolean; revs?: Record<string, number> };
    if (!j?.ok || !j.revs) return;
    const stale = Object.keys(j.revs).filter((k) => lastConfigRevs[k] !== j.revs![k]);
    if (!stale.length) return;
    applyConfig(await fetchConfig(stale));
  } catch { /* offline */ }
}

/** Boot-once hydrate + push of anything only this browser holds. */
async function hydrateConfig(): Promise<void> {
  const remote = await fetchConfig();
  if (!remote) return;
  restoreCarriedPending(remote, lastConfigRevs, isConfigMirroredKey);
  const local = localSnapshot(isConfigMirroredKey);
  applyRemote(remote, local, isConfigMirroredKey);
  const missing: Snapshot = {};
  for (const [k, v] of Object.entries(local)) if (!(k in remote) && !(k in pending)) missing[k] = v;
  if (Object.keys(missing).length) void pushConfigEntries(missing);
}

/** Push-driven invalidation: another tab/admin wrote config. Re-fetch only the
 *  keys of that domain — never the whole document, never on a timer. */
function startConfigWatch(): void {
  if (configWatchStarted || typeof window === "undefined") return;
  configWatchStarted = true;

  subscribeRealtimeClient((event) => {
    if (event.kind !== "config.changed") return;
    const domain = typeof event.data?.["domain"] === "string" ? (event.data["domain"] as string) : "";
    const keys = domain
      ? CONFIG_KEYS.filter((k) => k.split(".")[1] === domain)
      : CONFIG_KEYS.slice();
    void fetchConfig(keys.length ? keys : undefined).then(applyConfig);
  });

  // Safety net for installs without a working stream: minutes, not seconds.
  if (configPollTimer) return;
  configPollTimer = setInterval(() => {
    if (document.visibilityState === "hidden") return;
    void refreshConfigIfStale();
  }, CONFIG_POLL_MS);
  (configPollTimer as unknown as { unref?: () => void }).unref?.();
}


/** Pull the server snapshot into this browser, then seed anything the
 *  server is missing. Retries while the admin session settles. */
export function startPanelMirror(): void {
  if (typeof window === "undefined" || hydrated) return;
  // Single-flight: the router bootstrap, the app shell effect and the retry
  // ladder all call this. Only the first one may put a full snapshot request
  // on the wire; the others simply wait for it.
  if (bootInFlight) return;
  // Panel state must never live on the device: swap in the server-backed
  // storage before anything reads it, and push whatever this browser still
  // carried from an older build up to the server one last time.
  const carried = installServerBackedStorage();
  if (Object.keys(carried).length) {
    const carriedLive: Snapshot = {};
    const carriedConfig: Snapshot = {};
    for (const [k, v] of Object.entries(carried)) {
      if (isConfigMirroredKey(k)) carriedConfig[k] = v; else carriedLive[k] = v;
    }
    if (Object.keys(carriedLive).length) void pushEntries(carriedLive);
    if (Object.keys(carriedConfig).length) void pushConfigEntries(carriedConfig);
  }
  installWriteHook();
  attempts += 1;
  bootInFlight = (async () => {
    // A cached copy from a DIFFERENT install (uninstall + reinstall, restored
    // backup, new VPS) is thrown away before anything reads or re-uploads it,
    // and deleted nodes are dropped from the local registry.
    const wiped = await enforceInstallIdentity();
    if (wiped) {
      // The wipe's removeItem calls were queued as "removed" keys. They must
      // NEVER reach the server — that would delete the new install's data.
      dirty.clear();
      dirtyConfig.clear();
      if (installReloadPending()) return;
    }

    // Tier A and Tier B hydrate in parallel; only Tier B ever polls.
    const [remote] = await Promise.all([fetchAll(), hydrateConfig()]);

    if (!remote) {
      bootInFlight = null;
      if (attempts < 12 && !retryTimer) {
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          startPanelMirror();
        }, Math.min(30_000, 1_000 * attempts)) as unknown as ReturnType<typeof setTimeout>;
      }
      return;
    }

    restoreCarriedPending(remote, lastRevs, isMirroredKey);
    const local = localSnapshot();
    const changed = applyRemote(remote, local);
    hydrated = true;
    // Send anything queued before the server copy arrived (and the unsent
    // edits carried over from the previous page load).
    scheduleFlush();

    // Seed the server with anything only this browser has (first admin after
    // the upgrade, or keys created while offline).
    const missing: Snapshot = {};
    for (const [k, v] of Object.entries(local)) if (!(k in remote) && !(k in pending)) missing[k] = v;
    if (Object.keys(missing).length) void pushEntries(missing);

    // Always announce hydration — the shell waits on it before rendering, so
    // a server snapshot identical to this browser must still unblock the UI.
    try { window.dispatchEvent(new CustomEvent(PANEL_MIRROR_HYDRATED, { detail: { changed } })); } catch { /* older browsers */ }
    startPolling();
    startConfigWatch();
    bootInFlight = null;
  })();
}

/** Force-flush pending writes (used on page hide). */
export function flushPanelMirror(): void {
  if (!dirty.size && !dirtyConfig.size) return;
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (dirty.size) {
    const { entries, removed } = drain(dirty);
    void pushEntries(entries, removed);
  }
  if (dirtyConfig.size) {
    const { entries, removed } = drain(dirtyConfig);
    void pushConfigEntries(entries, removed);
  }
}
