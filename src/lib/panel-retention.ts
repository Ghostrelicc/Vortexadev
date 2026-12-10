// Server-enforced retention for mirrored panel blobs.
//
// The browser stores trim their own history, but the SERVER must not trust
// that: an old build, a stale tab, or a hand-crafted PUT can push an
// unbounded array into the durable store, and from then on every mirror
// read/write pays for it. These caps are applied inside kvPut() (and in the
// /api/panel/state PUT handler) so old data is dropped regardless of what the
// client sends.

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Keys that must never be persisted server-side (pure live telemetry). */
// gr.ui.snapshot.* is the per-browser screen cache (query-snapshot.ts); it
// belongs to one device and must never be shared through the server.
export const NOT_DURABLE_PREFIXES = ["grvpn.nodeSpeed.v2.", "grvpn.nodeSpeedHist.v2.", "gr.ui.snapshot."];

/** Browser-derived display/bookkeeping values. An older open tab may still
 *  send them; the server ignores them because it computes its own figures. */
export const BROWSER_DERIVED_KEYS = new Set([
  "gr.fleet.history.last.v2",
  "gr.user.activity.v1",
  "grvpn.nodes.events.seen.v1",
  "grvpn.bench.lastBootAt",
  "grvpn.uptime.baseline",
]);

export function isNotDurableKey(key: string): boolean {
  return BROWSER_DERIVED_KEYS.has(key) || NOT_DURABLE_PREFIXES.some((p) => key.startsWith(p));
}

/** hourly fleet/node history — 7 days at one bucket per hour. */
const HISTORY_KEEP = 168;
/** benchmark runs kept per node. */
const BENCH_KEEP = 20;
/** minute buckets kept per node in the speed history. */
const SPEED_HIST_KEEP = 500;
/** audit rows kept fleet-wide. */
const AUDIT_KEEP = 200;

function tail<T>(v: unknown, n: number): T[] | null {
  if (!Array.isArray(v)) return null;
  return v.length > n ? (v.slice(v.length - n) as T[]) : (v as T[]);
}

function byAscending(rows: any[], field: string): any[] {
  // Single forward scan first: stored history is already ascending in the
  // common case, so copying + sorting on every mirror write was pure waste.
  let prev = -Infinity;
  let sorted = true;
  for (const r of rows) {
    if (!r || typeof r !== "object") return rows;
    const n = Number(r[field]);
    if (!Number.isFinite(n)) return rows;
    if (n < prev) { sorted = false; break; }
    prev = n;
  }
  if (sorted) return rows;
  return [...rows].sort((a, b) => Number(a[field]) - Number(b[field]));
}

/**
 * Cap a parsed mirrored value for `key`. Returns the (possibly new) value;
 * unknown keys pass through untouched.
 */
export function trimMirrorValue(key: string, value: unknown): unknown {
  if (value == null) return value;

  if (key === "gr.fleet.history.v2") {
    return tail(value, HISTORY_KEEP) ?? value;
  }

  // Per-node hourly history: { [nodeId]: bucket[] }
  if (key === "gr.node.history.v2") {
    if (Array.isArray(value)) return tail(value, HISTORY_KEEP) ?? value;
    if (typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [id, rows] of Object.entries(value as Record<string, unknown>)) {
        out[id] = tail(rows, HISTORY_KEEP) ?? rows;
      }
      return out;
    }
    return value;
  }

  if (key === "grvpn.node.bench.v1" && typeof value === "object" && !Array.isArray(value)) {
    const out: Record<string, unknown> = {};
    for (const [id, row] of Object.entries(value as Record<string, any>)) {
      if (row && typeof row === "object" && Array.isArray(row.history)) {
        out[id] = { ...row, history: tail(row.history, BENCH_KEEP) };
      } else out[id] = row;
    }
    return out;
  }

  if (key.startsWith("grvpn.nodeSpeedHist.v2.")) {
    if (!Array.isArray(value)) return value;
    return tail(byAscending(value, "ts"), SPEED_HIST_KEEP) ?? value;
  }

  if (key === "grvpn.nodeAudit.v1") {
    if (!Array.isArray(value)) return value;
    return tail(byAscending(value, "at"), AUDIT_KEEP) ?? value;
  }

  return value;
}

/**
 * Same caps, applied to the JSON *string* form used by the localStorage
 * mirror (/api/panel/state). Returns the original string when nothing had to
 * change, so the caller's change detection keeps working.
 */
export function trimMirrorString(key: string, raw: string): string {
  if (raw.length < 512) return raw; // nothing worth trimming
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return raw; }
  const trimmed = trimMirrorValue(key, parsed);
  if (trimmed === parsed) return raw;
  try { return JSON.stringify(trimmed); } catch { return raw; }
}

/**
 * Parse-once helper for the server write path. `trimMirrorString` exists for
 * callers that only hold the JSON text; anything that needs the parsed value
 * afterwards must use this instead so the payload is not parsed twice.
 */
export function trimMirrorParsed(key: string, raw: string): unknown {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return raw; }
  return trimMirrorValue(key, parsed);
}
