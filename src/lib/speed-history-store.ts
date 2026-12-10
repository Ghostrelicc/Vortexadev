// Persistent throughput history per node.
//
// The live-speed chart samples every few seconds, which is far too dense to
// keep forever. This store folds every sample into a one-minute bucket that
// tracks the average and the peak for both directions, so a node keeps a real
// daily / weekly / monthly / all-time speed history across reloads instead of
// resetting to a short rolling window.

export type SpeedBucket = {
  /** Bucket start, ms epoch, aligned to the minute. */
  ts: number;
  /** Average bits/s in the user's download direction (server outbound). */
  down: number;
  /** Average bits/s in the user's upload direction (server inbound). */
  up: number;
  /** Peak bits/s seen inside the bucket. */
  peakDown: number;
  peakUp: number;
  /** Samples folded into the averages. */
  n: number;
  /** Average / peak users online (server-recorded history only). */
  online?: number;
  peakOnline?: number;
  peakIps?: number;
};

const MINUTE = 60_000;
/** Keep ~13 months so "all time" is meaningful without unbounded growth. */
const KEEP_MS = 400 * 24 * 60 * MINUTE;
const MAX_BUCKETS = 400 * 24 * 60; // hard cap, one per minute

const key = (nodeId: string) => `grvpn.nodeSpeedHist.v2.${nodeId}`;

function safeParse(raw: string | null): SpeedBucket[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v
      .map((b) => ({
        ts: Number(b?.ts ?? 0),
        down: Number(b?.down ?? 0),
        up: Number(b?.up ?? 0),
        peakDown: Number(b?.peakDown ?? b?.down ?? 0),
        peakUp: Number(b?.peakUp ?? b?.up ?? 0),
        n: Math.max(1, Number(b?.n ?? 1)),
      }))
      .filter((b) => Number.isFinite(b.ts) && b.ts > 0);
  } catch {
    return [];
  }
}

function prune(list: SpeedBucket[]): SpeedBucket[] {
  const cutoff = Date.now() - KEEP_MS;
  const kept = list.filter((b) => b.ts >= cutoff).sort((a, b) => a.ts - b.ts);
  return kept.length > MAX_BUCKETS ? kept.slice(kept.length - MAX_BUCKETS) : kept;
}

export function readSpeedHistory(nodeId: string): SpeedBucket[] {
  if (typeof localStorage === "undefined") return [];
  return prune(safeParse(localStorage.getItem(key(nodeId))));
}

/** Fold one live sample (bits/s) into the current minute bucket. */
export function recordSpeed(nodeId: string, down: number, up: number, at = Date.now()): SpeedBucket[] {
  if (typeof localStorage === "undefined") return [];
  const d = Number.isFinite(down) && down > 0 ? down : 0;
  const u = Number.isFinite(up) && up > 0 ? up : 0;
  const slot = Math.floor(at / MINUTE) * MINUTE;
  const list = readSpeedHistory(nodeId);
  const last = list[list.length - 1];
  if (last && last.ts === slot) {
    const n = last.n + 1;
    last.down = (last.down * last.n + d) / n;
    last.up = (last.up * last.n + u) / n;
    last.peakDown = Math.max(last.peakDown, d);
    last.peakUp = Math.max(last.peakUp, u);
    last.n = n;
  } else {
    list.push({ ts: slot, down: d, up: u, peakDown: d, peakUp: u, n: 1 });
  }
  const next = prune(list);
  try {
    localStorage.setItem(key(nodeId), JSON.stringify(next));
  } catch {
    /* quota — drop the oldest half and retry once */
    const half = next.slice(Math.floor(next.length / 2));
    try {
      localStorage.setItem(key(nodeId), JSON.stringify(half));
    } catch {
      /* give up silently */
    }
    return half;
  }
  return next;
}

export type SpeedRange = "live" | "daily" | "weekly" | "monthly" | "all";

const WINDOW_MS: Record<Exclude<SpeedRange, "live" | "all">, number> = {
  daily: 24 * 60 * MINUTE,
  weekly: 7 * 24 * 60 * MINUTE,
  monthly: 30 * 24 * 60 * MINUTE,
};

/** Bucket width (ms) used to downsample a range into a readable chart. */
export function rangeStep(range: SpeedRange, spanMs: number): number {
  if (range === "daily") return 5 * MINUTE;
  if (range === "weekly") return 30 * MINUTE;
  if (range === "monthly") return 2 * 60 * MINUTE;
  // all-time: aim for ~240 points across whatever span exists
  return Math.max(MINUTE, Math.ceil(spanMs / 240 / MINUTE) * MINUTE);
}

export type SpeedPoint = {
  ts: number; down: number; up: number; peakDown: number; peakUp: number;
  online: number; peakOnline: number;
};

/** Aggregate stored minute buckets into chart points for a named range. */
export function speedInRange(buckets: SpeedBucket[], range: SpeedRange): SpeedPoint[] {
  if (!buckets.length || range === "live") return [];
  const now = Date.now();
  const from = range === "all" ? buckets[0].ts : now - WINDOW_MS[range];
  const inRange = buckets.filter((b) => b.ts >= from);
  if (!inRange.length) return [];
  const step = rangeStep(range, now - inRange[0].ts);
  const map = new Map<number, SpeedPoint & { n: number }>();
  for (const b of inRange) {
    const slot = Math.floor(b.ts / step) * step;
    const cur = map.get(slot);
    if (cur) {
      const n = cur.n + b.n;
      cur.down = (cur.down * cur.n + b.down * b.n) / n;
      cur.up = (cur.up * cur.n + b.up * b.n) / n;
      cur.peakDown = Math.max(cur.peakDown, b.peakDown);
      cur.peakUp = Math.max(cur.peakUp, b.peakUp);
      cur.online = (cur.online * cur.n + (b.online ?? 0) * b.n) / n;
      cur.peakOnline = Math.max(cur.peakOnline, b.peakOnline ?? 0);
      cur.n = n;
    } else {
      map.set(slot, {
        ts: slot, down: b.down, up: b.up, peakDown: b.peakDown, peakUp: b.peakUp, n: b.n,
        online: b.online ?? 0, peakOnline: b.peakOnline ?? 0,
      });
    }
  }
  return [...map.values()]
    .sort((a, b) => a.ts - b.ts)
    .map(({ n: _n, ...p }) => p);
}

/** Average + peak summary over a range, for the card header. */
export function speedSummary(buckets: SpeedBucket[], range: SpeedRange) {
  const pts = range === "live" ? [] : speedInRange(buckets, range);
  let down = 0, up = 0, peakDown = 0, peakUp = 0, online = 0, peakOnline = 0;
  for (const p of pts) {
    down += p.down;
    up += p.up;
    online += p.online;
    peakDown = Math.max(peakDown, p.peakDown);
    peakUp = Math.max(peakUp, p.peakUp);
    peakOnline = Math.max(peakOnline, p.peakOnline);
  }
  const n = pts.length || 1;
  return {
    avgDown: down / n, avgUp: up / n, peakDown, peakUp,
    avgOnline: online / n, peakOnline, points: pts.length,
  };
}

export function formatSpeedTick(ts: number, range: SpeedRange): string {
  const d = new Date(ts);
  if (range === "daily") return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (range === "weekly") return d.toLocaleString([], { weekday: "short", hour: "2-digit" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Server-recorded history (keeps recording with no browser open). The server
 *  returns an already-reduced series for the range, so replies stay small. */
export type ServerSpeedView = Exclude<SpeedRange, "live"> | "hourly";
export async function fetchServerSpeedHistory(id: string, view: ServerSpeedView): Promise<SpeedBucket[]> {
  try {
    const res = await fetch(
      `/api/nodes/${encodeURIComponent(id)}/speed-history?range=${view}`,
      { credentials: "include" },
    );
    if (!res.ok) return [];
    const j = (await res.json()) as { buckets?: any[] };
    const rows = Array.isArray(j.buckets) ? j.buckets : [];
    return safeParse(JSON.stringify(rows)).map((b, i) => ({
      ...b,
      online: Number(rows[i]?.online ?? 0),
      peakOnline: Number(rows[i]?.peakOnline ?? 0),
      peakIps: Number(rows[i]?.peakIps ?? 0),
    }));
  } catch {
    return [];
  }
}

/** Shared query: one request per node+range however many cards are open;
 *  paused while the tab is hidden. */
export function serverSpeedHistoryQuery(id: string, view: ServerSpeedView, enabled = true) {
  return {
    queryKey: ["panel", "speed-history", id, view] as const,
    queryFn: () => fetchServerSpeedHistory(id, view),
    refetchInterval: view === "daily" ? 60_000 : 5 * 60_000,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
    enabled: enabled && !!id,
  };
}

/* ── Browser-side cache of the server history ──────────────────────────────
 * The server records; the browser keeps its own copy and draws every chart
 * from it. Each refresh asks only for rows newer than the newest one it has,
 * so a normal poll is a few rows. A new browser simply downloads the full
 * history once — nothing here decides anything, it is only a display copy.
 * The key is outside the mirrored panel namespaces, so it never goes back to
 * the server. */
const CACHE_KEY = (id: string) => `speedcache:v1:${id}`;
const HOUR = 60 * MINUTE;
/** Minute detail kept locally; older rows fold into hourly buckets. */
const MINUTE_DETAIL_MS = 26 * HOUR;

function readCache(id: string): SpeedBucket[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY(id)) || "[]");
    return Array.isArray(v) ? (v as SpeedBucket[]) : [];
  } catch {
    return [];
  }
}

function writeCache(id: string, rows: SpeedBucket[]) {
  try {
    localStorage.setItem(CACHE_KEY(id), JSON.stringify(rows));
  } catch {
    try { localStorage.setItem(CACHE_KEY(id), JSON.stringify(rows.slice(Math.floor(rows.length / 2)))); }
    catch { /* quota — the next sync rebuilds it */ }
  }
}

/** Pure: fold old minute rows into hourly buckets and drop anything past retention. */
export function compactSpeedCache(rows: SpeedBucket[], now = Date.now()): SpeedBucket[] {
  const cutoff = now - MINUTE_DETAIL_MS;
  const keepFrom = now - KEEP_MS;
  const out: SpeedBucket[] = [];
  for (const b of rows) {
    if (b.ts < keepFrom) continue;
    if (b.ts >= cutoff) { out.push(b); continue; }
    const slot = Math.floor(b.ts / HOUR) * HOUR;
    const cur = out[out.length - 1];
    if (cur && cur.ts === slot) {
      const n = cur.n + b.n;
      cur.down = (cur.down * cur.n + b.down * b.n) / n;
      cur.up = (cur.up * cur.n + b.up * b.n) / n;
      cur.online = ((cur.online ?? 0) * cur.n + (b.online ?? 0) * b.n) / n;
      cur.peakDown = Math.max(cur.peakDown, b.peakDown);
      cur.peakUp = Math.max(cur.peakUp, b.peakUp);
      cur.peakOnline = Math.max(cur.peakOnline ?? 0, b.peakOnline ?? 0);
      cur.peakIps = Math.max(cur.peakIps ?? 0, b.peakIps ?? 0);
      cur.n = n;
    } else {
      out.push({ ...b, ts: slot });
    }
  }
  return out;
}

/** Pure: replace every cached row at/after the first fresh row with the fresh rows. */
export function mergeSpeedRows(cached: SpeedBucket[], fresh: SpeedBucket[]): SpeedBucket[] {
  if (!fresh.length) return cached;
  const from = fresh[0].ts;
  return [...cached.filter((b) => b.ts < from), ...fresh].sort((a, b) => a.ts - b.ts);
}

/** Pull only new rows from the server, merge into the local copy, return it. */
export async function syncServerSpeed(id: string): Promise<SpeedBucket[]> {
  const cached = readCache(id);
  const since = cached.length ? cached[cached.length - 1].ts : 0;
  try {
    const res = await fetch(
      `/api/nodes/${encodeURIComponent(id)}/speed-history?since=${since}`,
      { credentials: "include" },
    );
    if (!res.ok) return cached;
    const j = (await res.json()) as { rows?: number[][] };
    const fresh: SpeedBucket[] = (Array.isArray(j.rows) ? j.rows : []).map((r) => ({
      ts: Number(r[0]), down: Number(r[1]) || 0, up: Number(r[2]) || 0,
      peakDown: Number(r[3]) || 0, peakUp: Number(r[4]) || 0, n: Math.max(1, Number(r[5]) || 1),
      online: Number(r[6]) || 0, peakOnline: Number(r[7]) || 0, peakIps: Number(r[8]) || 0,
    })).filter((b) => Number.isFinite(b.ts) && b.ts > 0);
    const next = compactSpeedCache(mergeSpeedRows(cached, fresh));
    writeCache(id, next);
    return next;
  } catch {
    return cached;
  }
}

/** One shared query per node (or "__fleet__"): tiny delta polls, paused while hidden. */
export function speedCacheQuery(id: string, enabled = true) {
  return {
    queryKey: ["panel", "speed-cache", id] as const,
    queryFn: () => syncServerSpeed(id),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    staleTime: 30_000,
    enabled: enabled && !!id,
  };
}
