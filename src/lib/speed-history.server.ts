// Server-owned speed + users-online history.
//
// The node "Speed" chart and the fleet "Speed history" card used to be built
// by the browser, so they only recorded while someone had the page open. The
// panel server now samples every live heartbeat on its own 10 s timer and
// keeps minute buckets (24 h) plus hourly buckets (~400 days) per node and for
// the whole fleet. Browsers only read the result.

import { kvGet, kvPut } from "@/lib/panel-store.server";

export type ServerSpeedBucket = {
  ts: number;
  down: number;
  up: number;
  peakDown: number;
  peakUp: number;
  n: number;
  /** Average users online inside the bucket. */
  online: number;
  peakOnline: number;
  /** Peak unique client IPs inside the bucket. */
  peakIps: number;
};

export const FLEET_SPEED_ID = "__fleet__";
const MINUTE = 60_000;
const HOUR = 3_600_000;
const MINUTE_KEEP = 24 * 60;
const HOUR_KEEP = 400 * 24;
/** Bits/s above this is a bad counter delta, not real traffic. */
const MAX_BPS = 100_000_000_000;
/** A beat older than this is not sampled (node is offline). */
const FRESH_MS = 30_000;
const PERSIST_MS = 5 * MINUTE;
/** Host logins that are not customers (mirrors the node page filter). */
const SYSTEM_LOGINS = new Set(["root", "ubuntu", "debian", "admin", "administrator", "ec2-user", "azureuser", "centos", "fedora", "opc", "sshd", "unknown", "-", ""]);

type Series = { minute: ServerSpeedBucket[]; hour: ServerSpeedBucket[] };

const g = globalThis as unknown as {
  __speedHist?: Map<string, Series>;
  __speedHistDirty?: Set<string>;
  __speedHistPersistAt?: number;
};
const state = (g.__speedHist ??= new Map());
const dirty = (g.__speedHistDirty ??= new Set());

const minKey = (id: string) => `speedHist.min.v1:${id}`;
const hourKey = (id: string) => `speedHist.hour.v1:${id}`;

export function toBps(bytesPerSec: unknown): number {
  const bits = Number(bytesPerSec ?? 0) * 8;
  return Number.isFinite(bits) && bits > 0 && bits <= MAX_BPS ? Math.round(bits) : 0;
}

/** Pure: fold one sample into a bucket list aligned to `width`. */
export function foldBucket(
  list: ServerSpeedBucket[],
  width: number,
  keep: number,
  s: { down: number; up: number; online: number; ips: number; at: number },
): ServerSpeedBucket[] {
  const slot = Math.floor(s.at / width) * width;
  const last = list[list.length - 1];
  if (last && last.ts === slot) {
    const n = last.n + 1;
    last.down = (last.down * last.n + s.down) / n;
    last.up = (last.up * last.n + s.up) / n;
    last.online = (last.online * last.n + s.online) / n;
    last.peakDown = Math.max(last.peakDown, s.down);
    last.peakUp = Math.max(last.peakUp, s.up);
    last.peakOnline = Math.max(last.peakOnline, s.online);
    last.peakIps = Math.max(last.peakIps ?? 0, s.ips);
    last.n = n;
  } else if (!last || slot > last.ts) {
    list.push({
      ts: slot, down: s.down, up: s.up, peakDown: s.down, peakUp: s.up, n: 1,
      online: s.online, peakOnline: s.online, peakIps: s.ips,
    });
  }
  if (list.length > keep) list.splice(0, list.length - keep);
  return list;
}

function load(id: string): Series {
  let s = state.get(id);
  if (s) return s;
  const arr = (v: unknown) => (Array.isArray(v) ? (v as ServerSpeedBucket[]) : []);
  s = { minute: arr(kvGet(minKey(id))), hour: arr(kvGet(hourKey(id))) };
  state.set(id, s);
  return s;
}

export function recordSpeedSample(id: string, down: number, up: number, online: number, ips: number, at = Date.now()) {
  const s = load(id);
  const sample = { down, up, online, ips, at };
  foldBucket(s.minute, MINUTE, MINUTE_KEEP, sample);
  foldBucket(s.hour, HOUR, HOUR_KEEP, sample);
  dirty.add(id);
}

/** Minute buckets for the last 24 h, hourly buckets before that. */
export function readSpeedSeries(id: string): ServerSpeedBucket[] {
  const s = load(id);
  const firstMinute = s.minute[0]?.ts ?? Infinity;
  return [...s.hour.filter((b) => b.ts + HOUR <= firstMinute), ...s.minute];
}

export type SpeedView = "daily" | "weekly" | "monthly" | "all" | "hourly";
const VIEW_WINDOW: Record<Exclude<SpeedView, "all">, number> = {
  daily: 24 * HOUR,
  weekly: 7 * 24 * HOUR,
  monthly: 30 * 24 * HOUR,
  hourly: 45 * 24 * HOUR,
};
const VIEW_STEP: Record<Exclude<SpeedView, "all">, number> = {
  daily: 5 * MINUTE,
  weekly: 30 * MINUTE,
  monthly: 2 * HOUR,
  hourly: HOUR,
};

/** Pure: merge buckets into `step`-wide buckets (averages weighted by n, peaks kept). */
export function downsample(rows: ServerSpeedBucket[], step: number): ServerSpeedBucket[] {
  const out: ServerSpeedBucket[] = [];
  for (const b of rows) {
    const slot = Math.floor(b.ts / step) * step;
    const cur = out[out.length - 1];
    if (cur && cur.ts === slot) {
      const n = cur.n + b.n;
      cur.down = (cur.down * cur.n + b.down * b.n) / n;
      cur.up = (cur.up * cur.n + b.up * b.n) / n;
      cur.online = (cur.online * cur.n + (b.online ?? 0) * b.n) / n;
      cur.peakDown = Math.max(cur.peakDown, b.peakDown);
      cur.peakUp = Math.max(cur.peakUp, b.peakUp);
      cur.peakOnline = Math.max(cur.peakOnline, b.peakOnline ?? 0);
      cur.peakIps = Math.max(cur.peakIps ?? 0, b.peakIps ?? 0);
      cur.n = n;
    } else {
      out.push({ ...b, ts: slot, online: b.online ?? 0, peakOnline: b.peakOnline ?? 0, peakIps: b.peakIps ?? 0 });
    }
  }
  // Rounded so the reply stays small.
  for (const b of out) {
    b.down = Math.round(b.down); b.up = Math.round(b.up);
    b.online = Math.round(b.online * 10) / 10;
  }
  return out;
}

/** Already-reduced series for one chart range (a few hundred points at most). */
export function readSpeedView(id: string, view: SpeedView, now = Date.now()): ServerSpeedBucket[] {
  const rows = readSpeedSeries(id);
  if (!rows.length) return [];
  if (view === "all") {
    const span = Math.max(MINUTE, now - rows[0].ts);
    return downsample(rows, Math.max(HOUR, Math.ceil(span / 240 / HOUR) * HOUR));
  }
  const from = now - VIEW_WINDOW[view];
  return downsample(rows.filter((b) => b.ts >= from), VIEW_STEP[view]);
}

/** Compact raw rows newer than `since` (inclusive, so the open bucket is
 *  refreshed). The browser keeps everything older in its own cache and draws
 *  the charts itself, so a normal refresh is only a handful of rows. */
export function readSpeedSince(id: string, since: number): number[][] {
  return readSpeedSeries(id)
    .filter((b) => b.ts >= since)
    .map((b) => [
      b.ts, Math.round(b.down), Math.round(b.up), Math.round(b.peakDown), Math.round(b.peakUp),
      b.n, Math.round((b.online ?? 0) * 10) / 10, b.peakOnline ?? 0, b.peakIps ?? 0,
    ]);
}

const viewCache = new Map<string, { at: number; rows: ServerSpeedBucket[] }>();
const VIEW_CACHE_MS = 30_000;

/** Cached readSpeedView: many open tabs cost one computation per 30 s. */
export function readSpeedViewCached(id: string, view: SpeedView): ServerSpeedBucket[] {
  const key = `${id}|${view}`;
  const hit = viewCache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < VIEW_CACHE_MS) return hit.rows;
  const rows = readSpeedView(id, view, now);
  viewCache.set(key, { at: now, rows });
  if (viewCache.size > 500) viewCache.clear();
  return rows;
}

const hourPersisted = new Map<string, string>();

export function persistSpeedHistory(force = false): void {
  const now = Date.now();
  if (!force && now - (g.__speedHistPersistAt ?? 0) < PERSIST_MS) return;
  g.__speedHistPersistAt = now;
  for (const id of dirty) {
    const s = state.get(id);
    if (!s) continue;
    try {
      kvPut(minKey(id), s.minute);
      // The long hourly list only changes shape when a new hour starts; write
      // it then (or on forced flush) instead of on every pass.
      const last = s.hour[s.hour.length - 1];
      const sig = `${s.hour.length}:${last?.ts ?? 0}`;
      if (force || hourPersisted.get(id) !== sig) {
        kvPut(hourKey(id), s.hour);
        hourPersisted.set(id, sig);
      }
    } catch (err) {
      console.warn("[speed-history] persist failed:", err);
    }
  }
  dirty.clear();
}

/** One pass: sample every fresh heartbeat plus the fleet total. */
export async function runSpeedSample(now = Date.now()): Promise<void> {
  const { readFleetBeats } = await import("@/lib/agent-beats.server");
  const beats = readFleetBeats() as unknown as Record<
    string,
    | {
        lastSeenAt?: number; nicIn?: number; nicOut?: number; onlineUsers?: string[];
        sessions?: { user?: string; ip?: string }[];
      }
    | undefined
  >;
  let down = 0, up = 0;
  const users = new Set<string>();
  const allIps = new Set<string>();
  let any = false;
  for (const [id, b] of Object.entries(beats)) {
    if (!b || id.includes("#") || now - Number(b.lastSeenAt ?? 0) > FRESH_MS) continue;
    any = true;
    const d = toBps(b.nicOut); // server outbound = user download
    const u = toBps(b.nicIn);
    const nodeUsers = new Set<string>();
    const nodeIps = new Set<string>();
    for (const name of b.onlineUsers ?? []) if (!SYSTEM_LOGINS.has(String(name).trim().toLowerCase())) nodeUsers.add(String(name).toLowerCase());
    for (const sess of Array.isArray(b.sessions) ? b.sessions : []) {
      if (sess?.user && !SYSTEM_LOGINS.has(String(sess.user).trim().toLowerCase())) nodeUsers.add(String(sess.user).toLowerCase());
      if (sess?.ip) nodeIps.add(String(sess.ip));
    }
    for (const n of nodeUsers) users.add(n);
    for (const ip of nodeIps) allIps.add(ip);
    down += d; up += u;
    recordSpeedSample(id, d, u, nodeUsers.size, nodeIps.size, now);
  }
  if (any) recordSpeedSample(FLEET_SPEED_ID, down, up, users.size, allIps.size, now);
  persistSpeedHistory();
}
