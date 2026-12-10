// p95/p99 timing recorder for the panel's hot server paths.
//
// Slowness on /api/panel/state and the KV store used to be invisible until an
// admin complained. Every hot call site now records its duration here and a
// rolling summary is logged once a minute, so a regression shows up in the
// journal (`journalctl -u autoscript-web`) before anyone notices in the UI.

const WINDOW = 512;

interface Bucket { samples: number[]; count: number; max: number }

const g = globalThis as unknown as {
  __panelTiming?: Map<string, Bucket>;
  __panelTimingReporter?: boolean;
};

const buckets = (g.__panelTiming ??= new Map<string, Bucket>());

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i]!;
}

export function recordTiming(name: string, ms: number): void {
  let b = buckets.get(name);
  if (!b) { b = { samples: [], count: 0, max: 0 }; buckets.set(name, b); }
  b.count++;
  b.max = Math.max(b.max, ms);
  b.samples.push(ms);
  if (b.samples.length > WINDOW) b.samples.shift();
}

/** Time a synchronous call. */
export function timed<T>(name: string, fn: () => T): T {
  const t0 = Date.now();
  try { return fn(); } finally { recordTiming(name, Date.now() - t0); }
}

/** Time an async call. */
export async function timedAsync<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try { return await fn(); } finally { recordTiming(name, Date.now() - t0); }
}

export interface TimingSummary {
  name: string; count: number; p50: number; p95: number; p99: number; max: number;
}

export function timingSummary(): TimingSummary[] {
  const out: TimingSummary[] = [];
  for (const [name, b] of buckets) {
    const sorted = [...b.samples].sort((x, y) => x - y);
    out.push({
      name,
      count: b.count,
      p50: pct(sorted, 50),
      p95: pct(sorted, 95),
      p99: pct(sorted, 99),
      max: b.max,
    });
  }
  return out.sort((a, b) => b.p95 - a.p95);
}

/** Log a rolling summary once a minute (idempotent across HMR). */
export function startTimingReporter(): void {
  if (g.__panelTimingReporter) return;
  if (typeof setInterval !== "function") return;
  g.__panelTimingReporter = true;
  const t = setInterval(() => {
    const rows = timingSummary().filter((r) => r.count > 0);
    if (!rows.length) return;
    const line = rows
      .map((r) => `${r.name} n=${r.count} p50=${r.p50}ms p95=${r.p95}ms p99=${r.p99}ms max=${r.max}ms`)
      .join(" | ");
    console.log(`[panel-timing] ${line}`);
  }, 60_000);
  (t as unknown as { unref?: () => void }).unref?.();
}
