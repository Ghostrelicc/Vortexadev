/** Item #1b diagnostics: prove (or rule out) that two measurers feed the same
 *  local/master node at once.
 *
 *  Two things can credit the TS ledger for the master box:
 *   - a real node agent heartbeat (statsSource !== "panel"), and
 *   - the browser master-beat relay POSTing /api/public/master-user-usage.
 *
 *  syncMasterUserUsage() backs off when `agentOwns` is true, but that guard
 *  depends on the master ever getting a statsSource on its beat entry. This
 *  ring buffer records every beat and every master-usage decision so the two
 *  paths can be observed side by side over a few beats.
 *
 *  Read it at GET /api/public/ownership-log?node=local-01
 */

export type OwnershipEvent = {
  ts: number;
  nodeId: string;
  kind: "beat" | "master-usage";
  statsSource?: string;
  beatAgeMs?: number;
  agentOwns?: boolean;
  skipped?: string;
  rows?: number;
  users?: number;
  bytes?: number;
};

const MAX = 400;

type Store = { events: OwnershipEvent[] };

const g = globalThis as unknown as { __ownershipLog?: Store };
const store: Store = (g.__ownershipLog ??= { events: [] });

export function recordOwnershipEvent(ev: OwnershipEvent) {
  store.events.push(ev);
  if (store.events.length > MAX) store.events.splice(0, store.events.length - MAX);
  // Also surface in the service log so it can be tailed live.
  try {
    console.log(
      `[ownership] ${ev.kind} node=${ev.nodeId} statsSource=${ev.statsSource ?? "-"}` +
        ` beatAgeMs=${ev.beatAgeMs ?? "-"} agentOwns=${ev.agentOwns ?? "-"}` +
        (ev.skipped ? ` skipped=${ev.skipped}` : "") +
        (ev.rows !== undefined ? ` rows=${ev.rows}` : "") +
        (ev.users !== undefined ? ` users=${ev.users}` : "") +
        (ev.bytes !== undefined ? ` bytes=${ev.bytes}` : ""),
    );
  } catch {
    /* logging must never break ingestion */
  }
}

export function readOwnershipLog(nodeId?: string, limit = 100): OwnershipEvent[] {
  const list = nodeId ? store.events.filter((e) => e.nodeId === nodeId) : store.events;
  return list.slice(-Math.max(1, Math.min(limit, MAX)));
}

/** Compact verdict for a node: did BOTH measurers write inside the window? */
export function summarizeOwnership(nodeId: string, windowMs = 10 * 60_000) {
  const since = Date.now() - windowMs;
  const events = store.events.filter((e) => e.nodeId === nodeId && e.ts >= since);
  const beats = events.filter((e) => e.kind === "beat");
  const usage = events.filter((e) => e.kind === "master-usage");
  const acceptedUsage = usage.filter((e) => !e.skipped);
  const agentBeats = beats.filter((e) => e.statsSource && e.statsSource !== "panel");
  return {
    nodeId,
    windowMs,
    beats: beats.length,
    agentBeats: agentBeats.length,
    lastStatsSource: beats.at(-1)?.statsSource ?? null,
    masterUsagePosts: usage.length,
    masterUsageAccepted: acceptedUsage.length,
    masterUsageSkipped: usage.length - acceptedUsage.length,
    bytesCreditedByMasterUsage: acceptedUsage.reduce((a, e) => a + (e.bytes ?? 0), 0),
    // The thing #1b is actually asking about.
    doubleMeasured: agentBeats.length > 0 && acceptedUsage.length > 0,
  };
}
