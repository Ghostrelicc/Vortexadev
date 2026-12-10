// Chart-ready traffic series.
//
// The usage graph used to plot whatever raw rows the panel happened to have,
// so a remote-node account (whose bytes only live in the node-pushed series)
// rendered a flat "0 B" line, and the visible window drifted with the data
// instead of always covering the selected period. Everything here produces
// zero-filled, fixed-width windows so "Daily" really shows a whole day.

export type ChartRow = { t: string; rxBytes: number; txBytes: number };
export type DayRow = { day: string; rxBytes: number; txBytes: number; totalBytes: number };

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Total bytes in a bucket list. */
export function totalRows(rows: ChartRow[] = []): number {
  return (rows ?? []).reduce((s, r) => s + num(r?.rxBytes) + num(r?.txBytes), 0);
}

/**
 * Pick the more complete of two series instead of summing them.
 *
 * The panel and the nodes measure THE SAME traffic, and hour buckets already
 * contain the minutes inside them. Summing those sources double-counted every
 * byte (the graph read ~2x the account's real usage), so the chart must choose
 * one series, never add them.
 */
export function preferRows(a: ChartRow[] = [], b: ChartRow[] = []): ChartRow[] {
  return totalRows(a) >= totalRows(b) ? (a ?? []) : (b ?? []);
}

/**
 * Hour buckets plus only the minute buckets newer than the last hour bucket.
 * Keeps the series live without counting the same minutes twice.
 */
export function hoursPlusFreshMinutes(hours: ChartRow[] = [], minutes: ChartRow[] = []): ChartRow[] {
  const lastHour = hours?.length ? new Date(hours[hours.length - 1].t).getTime() : 0;
  const fresh = (minutes ?? []).filter((m) => new Date(m?.t ?? 0).getTime() >= lastHour + 3600_000);
  return [...(hours ?? []), ...fresh];
}

/**
 * Convert a CUMULATIVE counter series into per-bucket deltas.
 *
 * Some panel builds report `traffic.fine` / `traffic.bihour` as running
 * lifetime totals instead of per-bucket amounts. Plotted as-is, the "last
 * hour" chart showed the account's all-time figure in every bucket and never
 * dropped back to zero after an idle hour. A series whose rx AND tx never
 * decrease over 3+ rows is treated as cumulative and differenced.
 */
export function deltaRows(rows: ChartRow[] = []): ChartRow[] {
  const list = (rows ?? [])
    .filter((r) => Number.isFinite(new Date(r?.t ?? 0).getTime()))
    .slice()
    .sort((a, b) => new Date(a.t).getTime() - new Date(b.t).getTime());
  if (list.length < 3) return list;
  let monotonic = true;
  for (let i = 1; i < list.length; i++) {
    if (num(list[i].rxBytes) < num(list[i - 1].rxBytes) || num(list[i].txBytes) < num(list[i - 1].txBytes)) {
      monotonic = false;
      break;
    }
  }
  // A genuinely flat/zero series is not cumulative, just idle.
  const last = list[list.length - 1];
  if (!monotonic || num(last.rxBytes) + num(last.txBytes) === 0) return list;
  const out: ChartRow[] = [];
  for (let i = 0; i < list.length; i++) {
    const prev = i === 0 ? { rxBytes: 0, txBytes: 0 } : list[i - 1];
    out.push({
      t: list[i].t,
      rxBytes: Math.max(0, num(list[i].rxBytes) - num(prev.rxBytes)),
      txBytes: Math.max(0, num(list[i].txBytes) - num(prev.txBytes)),
    });
  }
  return out;
}

/** Sum two bucket lists by timestamp (panel-measured + node-measured). */
export function mergeRows(a: ChartRow[] = [], b: ChartRow[] = []): ChartRow[] {
  const map = new Map<number, ChartRow>();
  for (const row of [...(a ?? []), ...(b ?? [])]) {
    const t = new Date(row?.t ?? 0).getTime();
    if (!Number.isFinite(t) || !t) continue;
    const cur = map.get(t);
    if (cur) {
      cur.rxBytes += num(row.rxBytes);
      cur.txBytes += num(row.txBytes);
    } else {
      map.set(t, { t: new Date(t).toISOString(), rxBytes: num(row.rxBytes), txBytes: num(row.txBytes) });
    }
  }
  return [...map.values()].sort((x, y) => new Date(x.t).getTime() - new Date(y.t).getTime());
}

/**
 * Fold rows into a fixed, gap-free window of `spanMs` ending now, bucketed
 * every `stepMs`. Empty buckets are emitted as zeros so the chart always
 * draws the complete period in one view.
 */
export function windowSeries(rows: ChartRow[] = [], stepMs: number, spanMs: number, now = Date.now()): ChartRow[] {
  const end = Math.floor(now / stepMs) * stepMs;
  const start = end - spanMs + stepMs;
  const slots = new Map<number, ChartRow>();
  for (let t = start; t <= end; t += stepMs) {
    slots.set(t, { t: new Date(t).toISOString(), rxBytes: 0, txBytes: 0 });
  }
  for (const row of rows ?? []) {
    const ts = new Date(row?.t ?? 0).getTime();
    if (!Number.isFinite(ts)) continue;
    const slot = Math.floor(ts / stepMs) * stepMs;
    const cur = slots.get(slot);
    if (!cur) continue;
    cur.rxBytes += num(row.rxBytes);
    cur.txBytes += num(row.txBytes);
  }
  return [...slots.values()];
}

/** Roll bucket rows up into calendar days and merge with panel day rows. */
export function dailyFromRows(rows: ChartRow[] = [], panelDaily: DayRow[] = []): DayRow[] {
  const map = new Map<string, DayRow>();
  const add = (day: string, rx: number, tx: number) => {
    const cur = map.get(day) ?? { day, rxBytes: 0, txBytes: 0, totalBytes: 0 };
    cur.rxBytes += rx;
    cur.txBytes += tx;
    cur.totalBytes = cur.rxBytes + cur.txBytes;
    map.set(day, cur);
  };
  for (const r of panelDaily ?? []) {
    if (!r?.day) continue;
    add(r.day, num(r.rxBytes), num(r.txBytes));
  }
  for (const r of rows ?? []) {
    const ts = new Date(r?.t ?? 0).getTime();
    if (!Number.isFinite(ts) || !ts) continue;
    add(new Date(ts).toISOString().slice(0, 10), num(r.rxBytes), num(r.txBytes));
  }
  return [...map.values()].sort((a, b) => a.day.localeCompare(b.day));
}
