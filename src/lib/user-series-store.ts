// Per-user traffic history as measured on the nodes.
//
// The panel's own `traffic.daily` / `traffic.fine` only knows about traffic it
// proxied itself, so an account living on a remote node showed "0 B" in every
// period card even while the node ledger counted tens of megabytes. Nodes push
// per-user byte deltas with every heartbeat; the panel folds those into minute
// and hour buckets, and this store turns them into UsageBucket rows the
// existing charts understand.

import { useEffect, useState } from "react";
import { getFeed, type UserSeriesRaw } from "./node-feed";
import { startPoll } from "./poll";
import type { UsageBucket } from "@/components/period-usage-grid";

const EMPTY: UserSeriesRaw = { m: {}, h: {} };

let cache: Record<string, UserSeriesRaw> = {};
let started = false;
const subs = new Set<(v: Record<string, UserSeriesRaw>) => void>();

async function pull() {
  const feed = await getFeed();
  if (feed.userSeries === cache) return;
  cache = feed.userSeries ?? {};
  for (const fn of subs) fn(cache);
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
    // Push-aware: per-user usage arrives on the stream; the 3 s loop is
    // only the fallback for panels without a live channel.
    startPoll(pull, 3_000, { pushKinds: ["user.usage"], refreshOnAnyPush: true });
}

export function useUserSeries(): Record<string, UserSeriesRaw> {
  const [value, setValue] = useState(cache);
  useEffect(() => {
    start();
    subs.add(setValue);
    setValue(cache);
    return () => { subs.delete(setValue); };
  }, []);
  return value;
}

function totalOfSeries(s: UserSeriesRaw): { bytes: number; latest: number } {
  let bytes = 0;
  let latest = 0;
  for (const src of [s.h ?? {}, s.m ?? {}]) {
    for (const [k, v] of Object.entries(src)) {
      bytes += Number(v?.[0] ?? 0) + Number(v?.[1] ?? 0);
      const t = Number(k);
      if (Number.isFinite(t) && t > latest) latest = t;
    }
  }
  return { bytes, latest };
}

/** Resolve ONE series for an account.
 *
 *  This used to return every series whose key matched any of the candidate
 *  names (accountId, username, SSH login) and the callers SUMMED them. When the
 *  panel held both a UUID-keyed row (Xray) and a username-keyed alias row (older
 *  SSH ingest) for the same account, the identical bytes were counted twice —
 *  which is why the "usage over time" chart and the period cards sat above the
 *  authoritative "Data used" figure and kept climbing while the account was
 *  offline. Union, never add.
 *
 *  Identity precedence, NOT byte count: the caller passes the candidates in
 *  canonical order (account UUID first, then panel username, then the SSH
 *  login). Picking "whichever alias holds the most bytes" is what let a stale
 *  username-keyed row — written by an older, double-billing ingest path and
 *  never retired — win over the correct UUID-keyed series, so the Traffic tab
 *  showed bytes the authoritative ledger had already corrected away. Take the
 *  FIRST candidate that carries traffic, and fall back to the most recent
 *  alias only when no canonical key exists at all. */
function pick(all: Record<string, UserSeriesRaw>, ...names: Array<string | undefined>): UserSeriesRaw[] {
  const seen = new Set<string>();
  let fallback: UserSeriesRaw | undefined;
  let fallbackLatest = -1;
  for (const n of names) {
    const key = String(n ?? "");
    if (!key || seen.has(key) || !all[key]) continue;
    seen.add(key);
    const series = all[key];
    const score = totalOfSeries(series);
    if (score.bytes > 0) return [series];
    if (score.latest > fallbackLatest) {
      fallback = series;
      fallbackLatest = score.latest;
    }
  }
  return fallback ? [fallback] : [];

}

/** Group raw series keys into one bucket per LOGICAL account.
 *
 *  Callers that iterate `nodeUserTotals[node]` see raw identity keys: an
 *  account can appear as its UUID, its username and its SSH login all at once
 *  (protocol reinstall, panel reinstall, username reuse). Summing each key
 *  separately adds the SAME bytes two or three times — the node page's "Last
 *  hour" card read ~100x the day total for exactly this reason. Grouping the
 *  aliases first lets {@link pick} collapse them to a single best series. */
export function aliasGroups(
  keys: Array<string | undefined>,
  accounts: Array<{ id?: string | number; username?: string; loginUsername?: string }>,
): string[][] {
  const remaining = new Set(keys.map((k) => String(k ?? "")).filter(Boolean));
  const groups: string[][] = [];
  for (const a of accounts ?? []) {
    const names = [a?.id, a?.username, a?.loginUsername]
      .map((v) => String(v ?? ""))
      .filter(Boolean);
    const hit = names.filter((n) => remaining.has(n));
    if (!hit.length) continue;
    for (const n of hit) remaining.delete(n);
    groups.push(hit);
  }
  for (const k of remaining) groups.push([k]);
  return groups;
}

/** Hour buckets → UsageBucket rows (rx = upload, tx = download). */
export function hourlyBuckets(all: Record<string, UserSeriesRaw>, ...names: Array<string | undefined>): UsageBucket[] {
  const merged = new Map<number, [number, number, number]>();
  for (const s of pick(all, ...names)) {
    for (const [k, v] of Object.entries(s.h ?? EMPTY.h)) {
      const t = Number(k);
      const cur = merged.get(t) ?? [0, 0, 0];
      merged.set(t, [
        cur[0] + Number(v?.[0] ?? 0),
        cur[1] + Number(v?.[1] ?? 0),
        (Number(cur[2]) || 0) + Number(v?.[2] ?? 0),
      ]);
    }
  }
  return [...merged.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, [down, up, undirected]]) => ({
      t: new Date(t).toISOString(),
      rxBytes: up,
      txBytes: down,
      undirectedBytes: Number(undirected) || 0,
    }));
}

/** Minute buckets → UsageBucket rows, used for the rolling "last hour" card. */
export function minuteBuckets(all: Record<string, UserSeriesRaw>, ...names: Array<string | undefined>): UsageBucket[] {
  const merged = new Map<number, [number, number, number]>();
  for (const s of pick(all, ...names)) {
    for (const [k, v] of Object.entries(s.m ?? EMPTY.m)) {
      const t = Number(k);
      const cur = merged.get(t) ?? [0, 0, 0];
      merged.set(t, [
        cur[0] + Number(v?.[0] ?? 0),
        cur[1] + Number(v?.[1] ?? 0),
        (Number(cur[2]) || 0) + Number(v?.[2] ?? 0),
      ]);
    }
  }
  return [...merged.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, [down, up, undirected]]) => ({
      t: new Date(t).toISOString(),
      rxBytes: up,
      txBytes: down,
      undirectedBytes: Number(undirected) || 0,
    }));
}

/** Live throughput in bits/s over the trailing two minutes.
 *
 *  The old version divided by `bucketCount * 60`, which assumes every bucket
 *  covers a full minute. The newest bucket almost never does (it started at
 *  most 59 s ago), so a real 40 Mb/s transfer was reported as anything from
 *  20 Mb/s down to 1 Mb/s depending on where in the minute the sample landed.
 *  Dividing by the actual elapsed span fixes the under-reporting. */
export function liveRateFromSeries(
  all: Record<string, UserSeriesRaw>,
  ...names: Array<string | undefined>
): { downBps: number; upBps: number } {
  const now = Date.now();
  const WINDOW_MS = 120_000;
  const from = now - WINDOW_MS;
  let down = 0, up = 0;
  let oldest = Infinity;
  for (const s of pick(all, ...names)) {
    for (const [k, v] of Object.entries(s.m ?? EMPTY.m)) {
      const t = Number(k);
      if (t < from) continue;
      down += Number(v?.[0] ?? 0);
      up += Number(v?.[1] ?? 0);
      if (t < oldest) oldest = t;
    }
  }
  if (!Number.isFinite(oldest) || down + up <= 0) return { downBps: 0, upBps: 0 };
  // Real elapsed time covered by the buckets we summed, clamped so a single
  // just-opened bucket can't explode the rate and a stale one can't flatten it.
  const spanMs = Math.min(WINDOW_MS, Math.max(20_000, now - oldest));
  const seconds = spanMs / 1000;
  return { downBps: Math.round((down * 8) / seconds), upBps: Math.round((up * 8) / seconds) };
}

/** Bring an incomplete bucket history up to its authoritative cumulative
 * counter without double-counting rows already present. Older installations
 * often have a valid lifetime counter but only recent hourly history; placing
 * that unrepresented baseline in the current bucket keeps the period and
 * month ledgers consistent from the point the panel recovered it. */
/** Merge two bucket lists (panel-measured + node-measured) by timestamp. */
export function mergeBuckets(a: UsageBucket[], b: UsageBucket[]): UsageBucket[] {
  if (!a.length) return b;
  if (!b.length) return a;
  const map = new Map<number, UsageBucket>();
  for (const row of [...a, ...b]) {
    const t = new Date(row.t).getTime();
    const cur = map.get(t);
    if (!cur) { map.set(t, { ...row }); continue; }
    map.set(t, {
      ...cur,
      rxBytes: cur.rxBytes + row.rxBytes,
      txBytes: cur.txBytes + row.txBytes,
    });
  }
  return [...map.values()].sort((x, y) => new Date(x.t).getTime() - new Date(y.t).getTime());
}

/** Direction split (download share) that does NOT change when the panel swaps
 *  which history source it renders.
 *
 *  The account page picks whichever series carries more bytes (node hour/minute
 *  buckets vs. the panel's daily rows). Those two sources have different
 *  directional shapes, so when a user disconnected — the freshest minute
 *  buckets aged out and the pick flipped — the card appeared to LOSE upload
 *  bytes and gain the same amount of download. Deriving the share once from
 *  every source we hold makes the split stable across that flip. */
export function stableDownShare(...sources: UsageBucket[][]): number | null {
  let down = 0;
  let up = 0;
  for (const rows of sources) {
    for (const r of rows ?? []) {
      down += Number(r.txBytes) || 0;
      up += Number(r.rxBytes) || 0;
    }
  }
  const total = down + up;
  return total > 0 ? down / total : null;
}

/** Re-split each bucket's total using a stable download share, leaving the
 *  bucket's magnitude (and therefore the chart shape) untouched. */
export function applyDownShare<T extends { rxBytes: number; txBytes: number }>(
  rows: T[],
  share: number | null,
): T[] {
  if (share === null) return rows;
  return rows.map((b) => {
    const total = (Number(b.rxBytes) || 0) + (Number(b.txBytes) || 0);
    const down = total * share;
    return { ...b, txBytes: down, rxBytes: Math.max(0, total - down) };
  });
}

/** DISPLAY-ONLY check: does a derived bucket history claim more bytes than the
 *  account's AUTHORITATIVE cumulative counter?
 *
 *  The minute/hour buckets are a derived cache. On a panel upgraded from a
 *  pre-fix build they can still hold bytes the protocol-scoped ledger never
 *  counted, and those rows cannot be reconstructed (the ledger carries no time
 *  distribution). We do NOT scale, divide, estimate or otherwise rewrite them —
 *  the buckets are rendered exactly as stored and the UI shows an explicit
 *  "history predates the current traffic accounting system" notice instead.
 *
 *  This function never feeds usage, quota, billing or the ledger. */
export function historyTotalBytes(rows: Array<{ rxBytes: number; txBytes: number }>): number {
  return rows.reduce((s, r) => s + (Number(r.rxBytes) || 0) + (Number(r.txBytes) || 0), 0);
}

export const LEGACY_HISTORY_NOTICE =
  "Historical data predates the current traffic accounting system";

/** True when the stored history exceeds the authoritative counter by more than
 *  `tolerance` (default 1%, absorbing rounding and in-flight heartbeats). */
export function isLegacyHistory(
  rows: Array<{ rxBytes: number; txBytes: number }>,
  authoritativeTotal: number,
  tolerance = 0.01,
): boolean {
  const cap = Math.max(0, Number(authoritativeTotal) || 0);
  const total = historyTotalBytes(rows);
  if (total <= 0) return false;
  return total > cap * (1 + tolerance);
}


/** Room above the lifetime counter before node history is treated as invalid. */
export const HISTORY_SLACK_RATIO = 1.1;
export const HISTORY_SLACK_BYTES = 256 * 1024 ** 2;

/** Choose which history an account's Traffic tab draws.
 *
 *  Normally the more complete of the two (node-measured vs the panel's daily
 *  table). But history can never legitimately exceed the account's lifetime
 *  "Used" figure, so a series above it (double-booked by an older panel) is
 *  never allowed to win just because it is bigger. */
export function pickHistory<T extends { rxBytes: number; txBytes: number }>(
  node: T[],
  panel: T[],
  lifetimeBytes: number,
): { rows: T[]; fromNode: boolean } {
  const life = Math.max(0, Number(lifetimeBytes) || 0);
  const cap = life > 0 ? life * HISTORY_SLACK_RATIO + HISTORY_SLACK_BYTES : Infinity;
  const n = historyTotalBytes(node);
  const p = historyTotalBytes(panel);
  const nodeOk = n <= cap;
  const panelOk = p <= cap;
  if (nodeOk && panelOk) return n >= p ? { rows: node, fromNode: true } : { rows: panel, fromNode: false };
  if (nodeOk) return { rows: node, fromNode: true };
  if (panelOk) return { rows: panel, fromNode: false };
  return n <= p ? { rows: node, fromNode: true } : { rows: panel, fromNode: false };
}
