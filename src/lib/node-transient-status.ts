// Short-lived "the operator just clicked X" overlay for node status.
//
// The persisted node status only tracks steady states (online / offline /
// disabled / degraded / installing / pending). When an admin clicks
// Restart / Stop / Update, none of those change immediately — the RPC returns
// ok, the agent bounces a few seconds later, and the card sits on "online"
// the entire time, giving no feedback that the action is in flight.
//
// This store keeps a per-node transient label ("restarting" | "stopping" |
// "updating") with a TTL. The card + detail badge prefer it over the derived
// liveStatus while it's active, and it self-clears when the TTL elapses so a
// stuck operation eventually reveals the real state again.

import { useEffect, useState } from "react";

export type NodeTransient = "restarting" | "stopping" | "updating";

interface Entry { kind: NodeTransient; until: number }

const state = new Map<string, Entry>();
const subs = new Set<() => void>();
let timer: number | null = null;

function notify() { for (const fn of subs) fn(); }

function sweep() {
  const now = Date.now();
  let changed = false;
  for (const [id, e] of state) {
    if (e.until <= now) { state.delete(id); changed = true; }
  }
  if (changed) notify();
  if (state.size === 0 && timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function ensureTimer() {
  if (timer !== null || typeof window === "undefined") return;
  timer = window.setInterval(sweep, 1000) as unknown as number;
}

/** Default TTLs: how long the transient label sticks around before we fall
 *  back to the real derived status. Update takes longest because the agent
 *  downloads + bounces itself. */
const DEFAULT_TTL: Record<NodeTransient, number> = {
  restarting: 25_000,
  stopping:   8_000,
  updating:   60_000,
};

export function markTransient(nodeId: string, kind: NodeTransient, ttlMs?: number) {
  if (!nodeId) return;
  const ttl = ttlMs ?? DEFAULT_TTL[kind];
  state.set(nodeId, { kind, until: Date.now() + ttl });
  ensureTimer();
  notify();
}

export function clearTransient(nodeId: string) {
  if (state.delete(nodeId)) notify();
}

export function getTransient(nodeId: string): NodeTransient | null {
  const e = state.get(nodeId);
  if (!e) return null;
  if (e.until <= Date.now()) { state.delete(nodeId); return null; }
  return e.kind;
}

/** React hook: re-renders the caller whenever `nodeId`'s transient changes
 *  (set / cleared / expired via the sweeper). */
export function useNodeTransient(nodeId: string | undefined): NodeTransient | null {
  const [, tick] = useState(0);
  useEffect(() => {
    const fn = () => tick((n) => n + 1);
    subs.add(fn);
    return () => { subs.delete(fn); };
  }, []);
  return nodeId ? getTransient(nodeId) : null;
}
