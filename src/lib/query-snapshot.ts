// Local UI snapshot.
//
// Every screen keeps its last painted numbers in localStorage, so switching
// sections (or coming back to the panel) shows the previous readings straight
// away and then quietly refreshes them in the background. Without this the
// panel rebuilt every card from an empty cache and the whole page flickered
// through skeletons on each navigation.

import type { QueryClient } from "@tanstack/react-query";

// v2: v1 stored query data that JSON could not represent (Maps became {}),
// which crashed the Nodes page with "object is not iterable" after a reload.
// v1 is discarded on boot and never read again.
const KEY = "gr.ui.snapshot.v2";
const LEGACY_KEYS = ["gr.ui.snapshot.v1"];
// Last-known readings are painted for up to a day (then refreshed in the
// background straight away), so a login after a panel update/restart shows
// real numbers instantly instead of zeros while the server answers.
const MAX_AGE_MS = 24 * 60 * 60_000;
// Usage figures move constantly; a copy older than this is not painted.
const TRAFFIC_MAX_AGE_MS = 30 * 60_000;
const SAVE_EVERY_MS = 1_500;

interface SnapshotEntry {
  key: unknown[];
  data: unknown;
  at: number;
}

/**
 * True only for values that survive a JSON round trip unchanged: plain
 * objects, arrays, strings, finite numbers, booleans and null. Map, Set, Date,
 * class instances, functions, NaN/Infinity would come back as something else
 * and break the screen that reads them, so such entries are never saved.
 */
export function isJsonSafe(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (value === null) return true;
  switch (typeof value) {
    case "string":
    case "boolean":
      return true;
    case "number":
      return Number.isFinite(value);
    case "object": {
      if (Array.isArray(value)) return value.every((v) => isJsonSafe(v, depth + 1));
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return false;
      for (const v of Object.values(value as Record<string, unknown>)) {
        if (v === undefined) continue;
        if (!isJsonSafe(v, depth + 1)) return false;
      }
      return true;
    }
    default:
      return false;
  }
}

function isPrivateSubscription(key: unknown[]): boolean {
  return key[0] === "sub-data" || key[0] === "sub-stats";
}

function isVolatile(key: unknown[]): boolean {
  const head = String(key[0] ?? "");
  return head === "presence" || head === "live" || head === "sessions" || isPrivateSubscription(key);
}

/** Usage readings (dashboard traffic, v2 traffic) get a shorter shelf life. */
function isTraffic(key: unknown[]): boolean {
  const head = String(key[0] ?? "");
  return head === "traffic" || (head === "v2" && key[1] === "traffic");
}

/** Max age a saved entry may have to be painted on boot. */
export function snapshotMaxAge(key: unknown[]): number {
  if (isVolatile(key)) return 0;
  return isTraffic(key) ? TRAFFIC_MAX_AGE_MS : MAX_AGE_MS;
}

export function hydrateQuerySnapshot(client: QueryClient) {
  if (typeof window === "undefined") return;
  for (const legacy of LEGACY_KEYS) {
    try {
      window.localStorage.removeItem(legacy);
    } catch {
      /* ignore */
    }
  }
  let entries: SnapshotEntry[] = [];
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    entries = parsed as SnapshotEntry[];
  } catch {
    return;
  }
  const safeEntries = entries.filter((entry) => !Array.isArray(entry?.key) || !isPrivateSubscription(entry.key));
  if (safeEntries.length !== entries.length) {
    try { window.localStorage.setItem(KEY, JSON.stringify(safeEntries)); } catch {}
  }
  const now = Date.now();
  for (const entry of safeEntries) {
    if (!entry || !Array.isArray(entry.key)) continue;
    if (isVolatile(entry.key)) continue;
    if (now - (entry.at || 0) > snapshotMaxAge(entry.key)) continue;
    try {
      // updatedAt keeps the data "stale", so Query refetches it in the
      // background while the cached numbers stay on screen.
      client.setQueryData(entry.key, entry.data, { updatedAt: entry.at });
    } catch {
      /* ignore a single bad entry */
    }
  }
}

export function persistQuerySnapshot(client: QueryClient) {
  if (typeof window === "undefined") return;
  let timer: number | null = null;

  const write = () => {
    timer = null;
    try {
      const now = Date.now();
      const entries: SnapshotEntry[] = [];
      for (const query of client.getQueryCache().getAll()) {
        const data = query.state.data;
        if (data === undefined) continue;
        if (isVolatile(query.queryKey as unknown[])) continue;
        if (now - query.state.dataUpdatedAt > MAX_AGE_MS) continue;
        // Never save data JSON would silently change (Map -> {}).
        if (!isJsonSafe(data)) continue;
        entries.push({
          key: query.queryKey as unknown[],
          data,
          at: query.state.dataUpdatedAt || now,
        });
      }
      const payload = JSON.stringify(entries);
      // Keep the snapshot small; a huge blob costs more to parse than it saves.
      if (payload.length > 2_000_000) return;
      window.localStorage.setItem(KEY, payload);
    } catch {
      /* quota or serialisation - the panel still works without a snapshot */
    }
  };

  const schedule = () => {
    if (timer !== null) return;
    timer = window.setTimeout(write, SAVE_EVERY_MS);
  };

  client.getQueryCache().subscribe((event) => {
    if (event.type === "updated") schedule();
  });
  window.addEventListener("pagehide", write);
}
