// Derived "is this user actually moving traffic right now" signal.
//
// Nodes always push cumulative per-user byte ledgers with every heartbeat, but
// some agents never report a session list (no client IP, no directional
// per-minute buckets). On those nodes the account page used to read
// "offline · 0 bps" while the usage counter kept climbing — obviously wrong.
//
// This store samples the ledger every poll and turns the growth between two
// samples into a real throughput figure plus the node the bytes landed on. It
// is the fallback the UI uses whenever the richer session data is missing.

import { useEffect, useState } from "react";
import { useNodeUserTotals, type NodeUserTotals } from "./node-user-usage-store";

const KEY = "gr.user.activity.v1";
/** A user counts as "active now" while their ledger grew this recently. */
export const ACTIVE_WINDOW_MS = 5_500;

interface Sample { bytes: number; at: number }
interface ActivityRow {
  /** last observed cumulative bytes per node */
  last: Record<string, Sample>;
  /** bytes/sec measured on the last growth, per node */
  bps: Record<string, number>;
  /** epoch ms of the last growth, per node */
  activeAt: Record<string, number>;
}
type ActivityMap = Record<string, ActivityRow>;

function load(): ActivityMap {
  if (typeof window === "undefined") return {};
  try { return JSON.parse(localStorage.getItem(KEY) || "{}") as ActivityMap; } catch { return {}; }
}
function save(v: ActivityMap) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* quota */ }
}

let cache: ActivityMap = load();

/** Fold a fresh ledger snapshot into the rolling activity map. */
export function absorb(totals: NodeUserTotals): ActivityMap {
  const now = Date.now();
  const next: ActivityMap = { ...cache };
  for (const [nodeId, users] of Object.entries(totals ?? {})) {
    for (const [user, raw] of Object.entries(users ?? {})) {
      const bytes = Number(raw ?? 0);
      if (!Number.isFinite(bytes)) continue;
      const row: ActivityRow = next[user]
        ? { last: { ...next[user].last }, bps: { ...next[user].bps }, activeAt: { ...next[user].activeAt } }
        : { last: {}, bps: {}, activeAt: {} };
      const prev = row.last[nodeId];
      if (prev && bytes > prev.bytes) {
        const secs = Math.max(1, (now - prev.at) / 1000);
        row.bps[nodeId] = Math.round(((bytes - prev.bytes) * 8) / secs);
        row.activeAt[nodeId] = now;
      } else if (prev && now - (row.activeAt[nodeId] ?? 0) > ACTIVE_WINDOW_MS) {
        row.bps[nodeId] = 0;
      }
      row.last[nodeId] = { bytes, at: now };
      next[user] = row;
    }
  }
  cache = next;
  save(next);
  return next;
}

/** Drop every cached sample for a username. Called by account purge so a
 *  reused username starts from a clean baseline instead of comparing new
 *  low byte counts against the previous account's stale cumulative total. */
export function clearActivity(username?: string): boolean {
  const name = (username ?? "").trim();
  if (!name) return false;
  if (cache[name] === undefined) return false;
  const next = { ...cache };
  delete next[name];
  cache = next;
  save(next);
  return true;
}

export interface UserActivity {
  /** true while the fleet ledger grew inside the active window */
  active: boolean;
  /** combined bits/s across every node that saw growth */
  bps: number;
  /** epoch ms of the most recent measured growth (0 = never) */
  lastAt: number;
  /** nodes currently carrying this user's traffic */
  nodes: string[];
  /** bits/s per node */
  bpsByNode: Record<string, number>;
}

const IDLE: UserActivity = { active: false, bps: 0, lastAt: 0, nodes: [], bpsByNode: {} };

export function activityOf(map: ActivityMap, ...names: Array<string | undefined>): UserActivity {
  const now = Date.now();
  let lastAt = 0;
  const bpsByNode: Record<string, number> = {};
  for (const name of names) {
    const row = name ? map[name] : undefined;
    if (!row) continue;
    for (const [nodeId, at] of Object.entries(row.activeAt ?? {})) {
      lastAt = Math.max(lastAt, at);
      if (now - at > ACTIVE_WINDOW_MS) continue;
      const v = Number(row.bps?.[nodeId] ?? 0);
      bpsByNode[nodeId] = Math.max(bpsByNode[nodeId] ?? 0, v);
    }
  }
  const nodes = Object.keys(bpsByNode);
  const bps = Object.values(bpsByNode).reduce((sum, value) => sum + value, 0);
  return { active: nodes.length > 0, bps, lastAt, nodes, bpsByNode };
}

/** Live activity for one account, refreshed with the ledger poll. */
export function useUserActivity(username?: string, loginUsername?: string): UserActivity {
  const totals = useNodeUserTotals();
  const [value, setValue] = useState<UserActivity>(IDLE);
  useEffect(() => {
    const map = absorb(totals);
    setValue(activityOf(map, username, loginUsername));
    // Decay the "active" flag even when no new ledger arrives.
    const t = window.setInterval(() => setValue(activityOf(cache, username, loginUsername)), 1_000);
    return () => window.clearInterval(t);
  }, [totals, username, loginUsername]);
  return value;
}
