// Automatic delivery reconciler.
//
// A config push can land in one of two states: APPLIED (confirmed live on the
// node) or merely MIRRORED ("Saved — will apply on next heartbeat"). Until now
// a mirrored-only push sat there until an admin pressed "Push now", even when
// the node was online seconds later. This loop closes that gap: whenever a node
// is enabled and has been seen recently, any pending (mirrored-only or failed)
// push is retried automatically with backoff, so the badge flips to
// "Applied on node" on its own.

import { listNodes, pushNodeUsers, type NodeRow } from "./nodes-store";
import { getPushStatus } from "./node-push-status-store";

/** How often we look for pending deliveries. */
const TICK_MS = 20_000;
/** A node counts as reachable when its last heartbeat is this fresh. */
const ONLINE_WINDOW_MS = 5 * 60_000;
/** Backoff schedule between automatic retries for the same node. */
const BACKOFF_MS = [15_000, 30_000, 60_000, 120_000, 300_000];

const attempts = new Map<string, { n: number; nextAt: number }>();
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

function isOnline(row: NodeRow): boolean {
  if (row.status === "disabled") return false;
  if (row.isMaster || row.id === "local-01") return true;
  return !!row.lastSeenAt && Date.now() - row.lastSeenAt < ONLINE_WINDOW_MS;
}

/** Pending = we have a push record that never got confirmed on the box. */
function isPending(nodeId: string): boolean {
  const st = getPushStatus(nodeId);
  if (!st) return false;
  if (st.applied === true) return false;
  const empty = st.counts.xray + st.counts.ssh + st.counts.zivpn === 0;
  // Nothing to deliver is a finished state, not a pending one.
  if (empty && (st.mirrored === true || st.ok === true)) return false;
  return true;
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    for (const row of listNodes()) {
      if (!isOnline(row) || !isPending(row.id)) {
        attempts.delete(row.id);
        continue;
      }
      const state = attempts.get(row.id);
      if (state && now < state.nextAt) continue;
      const n = state ? state.n : 0;
      attempts.set(row.id, {
        n: n + 1,
        nextAt: now + (BACKOFF_MS[Math.min(n, BACKOFF_MS.length - 1)] ?? 300_000),
      });
      try {
        const r = await pushNodeUsers(row);
        // Confirmed live → stop retrying and let the badge settle.
        if (r.applied === true) attempts.delete(row.id);
      } catch { /* keep the backoff and try again later */ }
    }
  } finally {
    running = false;
  }
}

/** Start the background reconciler (idempotent). Returns a stop function. */
export function startPushReconciler(): () => void {
  if (typeof window === "undefined") return () => {};
  if (timer) return () => {};
  // First sweep shortly after mount so a page reload also self-heals.
  const kick = setTimeout(() => void tick(), 5_000);
  timer = setInterval(() => void tick(), TICK_MS);
  return () => {
    clearTimeout(kick);
    if (timer) clearInterval(timer);
    timer = undefined;
  };
}
