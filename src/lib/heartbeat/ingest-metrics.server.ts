// Phase "fleet scale" (PROMPT.md §9) — item E.
//
// The heavy half of a heartbeat already moved to the queue worker. What is
// left on the request thread is: HMAC verify + JSON parse (guard), the ack
// build, and the BullMQ enqueue. At 1,000 nodes beating every 3-4s that path
// runs ~300x/s, so it needs to be measured rather than assumed cheap.
//
// This is a fixed-cost, allocation-free recorder: three running sums and a
// small reservoir for percentiles. It is exposed on GET /api/status under
// runtime.heartbeatIngest so a staging load test can read real numbers.

const CAP = 512;

interface Track {
  count: number;
  totalMs: number;
  maxMs: number;
  samples: Float64Array;
  cursor: number;
  filled: number;
}

function track(): Track {
  return { count: 0, totalMs: 0, maxMs: 0, samples: new Float64Array(CAP), cursor: 0, filled: 0 };
}

export type IngestPhase = "guard" | "ack" | "dispatch" | "total";

const g = globalThis as unknown as {
  __beatIngest?: Record<IngestPhase, Track> & { since: number; rejected: number; inline: number };
};

const m = (g.__beatIngest ??= {
  guard: track(),
  ack: track(),
  dispatch: track(),
  total: track(),
  since: Date.now(),
  rejected: 0,
  inline: 0,
});

export function observeIngest(phase: IngestPhase, ms: number): void {
  const t = m[phase];
  t.count += 1;
  t.totalMs += ms;
  if (ms > t.maxMs) t.maxMs = ms;
  t.samples[t.cursor] = ms;
  t.cursor = (t.cursor + 1) % CAP;
  if (t.filled < CAP) t.filled += 1;
}

export function noteRejectedBeat(): void {
  m.rejected += 1;
}

export function noteInlineBeat(): void {
  m.inline += 1;
}

function pct(t: Track, p: number): number {
  if (!t.filled) return 0;
  const a = Array.from(t.samples.slice(0, t.filled)).sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] ?? 0;
}

function summary(t: Track) {
  return {
    count: t.count,
    avgMs: t.count ? Number((t.totalMs / t.count).toFixed(3)) : 0,
    p50Ms: Number(pct(t, 50).toFixed(3)),
    p95Ms: Number(pct(t, 95).toFixed(3)),
    p99Ms: Number(pct(t, 99).toFixed(3)),
    maxMs: Number(t.maxMs.toFixed(3)),
  };
}

/** Snapshot for GET /api/status. Includes the achieved beats/sec. */
export function ingestHealth() {
  const windowS = Math.max(1, (Date.now() - m.since) / 1000);
  return {
    since: m.since,
    beatsPerSec: Number((m.total.count / windowS).toFixed(2)),
    rejected: m.rejected,
    inlineProcessed: m.inline,
    guard: summary(m.guard),
    ack: summary(m.ack),
    dispatch: summary(m.dispatch),
    total: summary(m.total),
  };
}
