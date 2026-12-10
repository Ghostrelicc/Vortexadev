// Node capacity benchmark + network health, persisted per node.
//
// Three distinct measurements, all real (nothing here is synthesised):
//
//   • speedtest  — the node measures its own throughput against Cloudflare's
//                  keyless speed endpoints and reports usable Mbps. From that
//                  we quote a serving capacity: sustainable TiB/month and a
//                  concurrent-user estimate.
//   • probe      — ICMP (TCP fallback) latency, jitter and packet loss from the
//                  node out to the internet. This is the node-quality score.
//   • panel RTT  — round-trip time measured in *your* browser to the node's
//                  agent, i.e. "what is my ping to this node right now".
//
// Results are cached in localStorage so the numbers survive navigation, with a
// bounded history for trend display.

import { nodeRpc, type NodeRow } from "./nodes-store";
import { api } from "./api";

export interface BenchCapacity {
  usableMbps: number;
  dutyCycle: number;
  monthlyBytes: number;
  monthlyTiB: number;
  concurrentUsers: number;
  perUserMbps: number;
}

export interface BenchResult {
  ok: boolean;
  iface: string;
  linkMbps: number;
  downMbps: number;
  upMbps: number;
  capacity?: BenchCapacity;
  measuredAt: number;
  error?: string;
}

export interface ProbeTargetResult {
  target: string;
  ok: boolean;
  lossPct: number;
  minMs: number;
  avgMs: number;
  maxMs: number;
  jitterMs: number;
  error?: string;
  mode?: string;
}

export interface ProbeResult {
  ok: boolean;
  results: ProbeTargetResult[];
  avgMs: number;
  lossPct: number;
  jitterMs: number;
  measuredAt: number;
  /** True when this node has no probe channel (the panel's own box), so the
   *  measurement was not attempted — this is not a benchmark failure. */
  skipped?: boolean;
}


export interface PanelRtt {
  ok: boolean;
  minMs: number;
  avgMs: number;
  maxMs: number;
  jitterMs: number;
  lossPct: number;
  samples: number;
  measuredAt: number;
  error?: string;
}

export interface NodeBench {
  bench?: BenchResult;
  probe?: ProbeResult;
  rtt?: PanelRtt;
  /** Most recent CPU/RAM/disk sample taken alongside a benchmark run. */
  sys?: SysSample;
  /** Bandwidth the benchmarks themselves have burned on this node, in bytes. */
  testBytes?: number;
  testRuns?: number;
  history: { at: number; downMbps: number; upMbps: number; avgMs: number; lossPct: number }[];
}

const KEY = "grvpn.node.bench.v1";
const MAX_HISTORY = 40;

function read(): Record<string, NodeBench> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" ? (v as Record<string, NodeBench>) : {};
  } catch { return {}; }
}
function write(v: Record<string, NodeBench>) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* quota */ }
}

export function getBench(nodeId: string): NodeBench {
  return read()[nodeId] ?? { history: [] };
}

function patch(nodeId: string, fn: (cur: NodeBench) => NodeBench) {
  const all = read();
  const next = fn(all[nodeId] ?? { history: [] });
  all[nodeId] = { ...next, history: (next.history ?? []).slice(-MAX_HISTORY) };
  write(all);
  // Fleet capacity is derived from these rows — tell listeners to recompute.
  if (typeof window !== "undefined") window.dispatchEvent(new Event("grvpn:capacity"));
  return all[nodeId];
}

/** Store the benchmark a node ran on itself and reported in its heartbeat,
 *  unless a newer result is already saved. */
export function recordSelfBench(nodeId: string, b: BenchResult): void {
  const cur = getBench(nodeId).bench;
  if (cur && cur.measuredAt >= b.measuredAt && (cur.ok || !b.ok)) return;
  patch(nodeId, (c) => (b.ok ? trend({ ...c, bench: b }) : { ...c, bench: b }));
}

/** Drop benchmark rows for nodes that no longer exist, so a deleted node stops
 *  contributing to the fleet capacity total. */
export function pruneBench(keepIds: string[]) {
  const keep = new Set(keepIds);
  const all = read();
  let changed = false;
  for (const id of Object.keys(all)) {
    if (!keep.has(id)) { delete all[id]; changed = true; }
  }
  if (changed) {
    write(all);
    if (typeof window !== "undefined") window.dispatchEvent(new Event("grvpn:capacity"));
  }
}

function trend(cur: NodeBench): NodeBench {
  const at = Date.now();
  return {
    ...cur,
    history: [
      ...(cur.history ?? []),
      {
        at,
        downMbps: cur.bench?.downMbps ?? 0,
        upMbps: cur.bench?.upMbps ?? 0,
        avgMs: cur.probe?.avgMs ?? 0,
        lossPct: cur.probe?.lossPct ?? 0,
      },
    ],
  };
}

/** Test payload presets — smaller = less of the node's paid transit burned. */
export const SPEEDTEST_PRESETS = {
  light: 10_000_000,
  standard: 50_000_000,
  thorough: 120_000_000,
} as const;
export type SpeedtestPreset = keyof typeof SPEEDTEST_PRESETS;

/** Ask the node to benchmark its own uplink and derive serving capacity. */
// One benchmark per node at a time. Provisioning auto-run, the fleet boot
// benchmark and the manual "Benchmark all nodes" button can all target the
// same node at once; stacked speedtests saturate the node's uplink, starve its
// heartbeat, and the panel then shows a healthy node as offline. Overlapping
// callers now share the single in-flight measurement.
const inFlightBench = new Map<string, Promise<BenchResult>>();
const inFlightProbe = new Map<string, Promise<ProbeResult>>();

export function runNodeSpeedtest(row: NodeRow, bytes: number = SPEEDTEST_PRESETS.standard): Promise<BenchResult> {
  const running = inFlightBench.get(row.id);
  if (running) return running;
  const p = _runNodeSpeedtest(row, bytes).finally(() => inFlightBench.delete(row.id));
  inFlightBench.set(row.id, p);
  return p;
}

async function _runNodeSpeedtest(row: NodeRow, bytes: number): Promise<BenchResult> {
  // The node keeps itself inside a ~30 s wall clock (see netbench.py). The
  // panel therefore waits 45 s: short enough that nginx (60 s default
  // proxy_read_timeout) and Cloudflare (~100 s) can never cut the connection
  // first, which is what turned a slow benchmark into "no response at all".
  // local-01 is served by the panel box's local agent API rather than the
  // TLS-pinned remote-agent route. Routing it through nodeRpc made every
  // fleet benchmark fail before netbench could run because the local agent
  // does not participate in the remote handshake/pin flow.
  if (row.id === "local-01" || row.isMaster) {
    const localHasAgent = Boolean((row.panelDomain || row.vpnDomain || row.ip) && row.agentPort);
    try {
      const local = await api.system.speedtest() as Record<string, unknown>;
      const downMbps = Number(local.downMbps ?? local.downloadMbps ?? local.download ?? 0);
      const upMbps = Number(local.upMbps ?? local.uploadMbps ?? local.upload ?? 0);
      const bench: BenchResult = {
        ok: Boolean(local.ok ?? (downMbps > 0 || upMbps > 0)),
        iface: String(local.iface ?? "local"),
        linkMbps: Number(local.linkMbps ?? 0),
        downMbps,
        upMbps,
        measuredAt: Number(local.measuredAt ?? Date.now()),
        error: local.error ? String(local.error) : "",
      };
      // Nothing measured through the panel API, but this box also runs the
      // node agent: ask the agent directly instead of reporting a failure.
      if (!bench.ok && downMbps <= 0 && localHasAgent) {
        const viaAgent = await _speedtestViaAgent(row, bytes);
        if (viaAgent.ok || viaAgent.downMbps > 0) return viaAgent;
      }
      patch(row.id, (cur) => trend({ ...cur, bench, testRuns: (cur.testRuns ?? 0) + 1 }));
      return bench;
    } catch (error) {
      if (localHasAgent) {
        const viaAgent = await _speedtestViaAgent(row, bytes);
        if (viaAgent.ok || viaAgent.downMbps > 0) return viaAgent;
      }
      const failed: BenchResult = {
        ok: false, iface: "", linkMbps: 0, downMbps: 0, upMbps: 0,
        measuredAt: Date.now(), error: error instanceof Error ? error.message : "local speedtest failed",
      };
      patch(row.id, (cur) => ({ ...cur, bench: failed }));
      return failed;
    }
  }
  void bytes;
  return _speedtestViaHeartbeat(row);
}

/** Node version that measures itself and accepts heartbeat benchmark requests. */
export const SELF_BENCH_MIN_VERSION = "2.39.0";
/** How long the panel waits for the node's own ~2 min test to come back. */
const SELF_BENCH_WAIT_MS = 5 * 60_000;
const SELF_BENCH_POLL_MS = 5_000;

export function versionAtLeast(v: string | undefined | null, min: string): boolean {
  const a = String(v ?? "").split(".").map((x) => parseInt(x, 10) || 0);
  const b = min.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

type BeatBench = Partial<BenchResult> & { state?: string; reqId?: string; servers?: unknown };

/** Turn the node's heartbeat benchmark into the stored result shape. */
export function benchFromBeat(b: BeatBench): BenchResult {
  return {
    ok: !!b.ok && (Number(b.downMbps) > 0 || Number(b.upMbps) > 0),
    iface: String(b.iface ?? ""),
    linkMbps: Number(b.linkMbps ?? 0),
    downMbps: Number(b.downMbps ?? 0),
    upMbps: Number(b.upMbps ?? 0),
    capacity: b.capacity,
    measuredAt: Number(b.measuredAt ?? Date.now()),
    error: b.error ? String(b.error) : "",
  };
}

/**
 * The panel never runs the speed test on a remote node. It queues a request
 * that the node's next heartbeat reply carries; the node runs its own test
 * (several servers, ~20 s each, ~2 min total) and reports it in a later beat.
 */
async function _speedtestViaHeartbeat(row: NodeRow): Promise<BenchResult> {
  const fail = (error: string): BenchResult => {
    const failed: BenchResult = {
      ok: false, iface: "", linkMbps: 0, downMbps: 0, upMbps: 0, measuredAt: Date.now(), error,
    };
    patch(row.id, (cur) => ({ ...cur, bench: failed }));
    return failed;
  };
  const { getNodeBeats } = await import("./node-feed");
  const readBeat = async () =>
    ((await getNodeBeats<{ version?: string; bench?: BeatBench }>(row.id).catch(() => ({}))) as
      Record<string, { version?: string; bench?: BeatBench }>)[row.id];
  const first = await readBeat();
  if (first?.version && !versionAtLeast(first.version, SELF_BENCH_MIN_VERSION)) {
    return fail(`update the node to ${SELF_BENCH_MIN_VERSION} or newer — it runs the benchmark itself`);
  }
  let reqId = "";
  try {
    const { requestNodeBenchmark } = await import("./fleet.functions");
    reqId = (await requestNodeBenchmark({ data: { nodeId: row.id } })).id;
  } catch (e) {
    return fail(e instanceof Error ? e.message : "could not queue the benchmark");
  }
  const until = Date.now() + SELF_BENCH_WAIT_MS;
  let last = "";
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, SELF_BENCH_POLL_MS));
    const b = (await readBeat())?.bench;
    last = String(b?.state ?? last);
    if (b && b.reqId === reqId && b.state !== "running") {
      const bench = benchFromBeat(b);
      patch(row.id, (cur) => (bench.ok
        ? trend({ ...cur, bench, testRuns: (cur.testRuns ?? 0) + 1 })
        : { ...cur, bench }));
      return bench;
    }
  }
  return fail(`the node did not report a result within 5 min${last ? ` (last state: ${last})` : ""}`);
}

/** Speedtest through the node agent's pinned RPC channel. */
async function _speedtestViaAgent(row: NodeRow, bytes: number): Promise<BenchResult> {

  const res = await nodeRpc(row, "net.speedtest", { bytes, timeoutSec: 12 }, { timeoutMs: 45_000 });
  if (!res.ok) {
    const failed: BenchResult = {
      ok: false, iface: "", linkMbps: 0, downMbps: 0, upMbps: 0,
      measuredAt: Date.now(), error: res.detail,
    };
    patch(row.id, (cur) => ({ ...cur, bench: failed }));
    return failed;
  }
  const d = (res.data ?? {}) as Partial<BenchResult> & { node?: Partial<BenchResult> };
  const src = (d.node && typeof d.node === "object" ? d.node : d) as Partial<BenchResult>;
  const bench: BenchResult = {
    ok: !!src.ok,
    iface: String(src.iface ?? ""),
    linkMbps: Number(src.linkMbps ?? 0),
    downMbps: Number(src.downMbps ?? 0),
    upMbps: Number(src.upMbps ?? 0),
    capacity: src.capacity,
    measuredAt: Number(src.measuredAt ?? Date.now()),
    error: src.error ? String(src.error) : "",
  };
  patch(row.id, (cur) => trend({
    ...cur,
    bench,
    // down + up each move roughly `bytes`; this is the transit the test spent.
    testBytes: (cur.testBytes ?? 0) + bytes * 2,
    testRuns: (cur.testRuns ?? 0) + 1,
  }));
  return bench;
}

/** Latency / jitter / packet-loss measured *from* the node to public targets. */
export function probeNodeNetwork(row: NodeRow, targets?: string[]): Promise<ProbeResult> {
  const running = inFlightProbe.get(row.id);
  if (running) return running;
  const p = _probeNodeNetwork(row, targets).finally(() => inFlightProbe.delete(row.id));
  inFlightProbe.set(row.id, p);
  return p;
}

async function _probeNodeNetwork(row: NodeRow, targets?: string[]): Promise<ProbeResult> {
  const empty: ProbeResult = { ok: false, results: [], avgMs: 0, lossPct: 100, jitterMs: 0, measuredAt: Date.now() };
  // The panel's own box answers on the local agent API, which has no
  // `net.probe` channel. Attempting the pinned remote RPC always failed and
  // painted the local node red in "Benchmark all nodes"; report it as not
  // attempted instead, and keep any earlier probe result intact.
  const hasRemoteChannel = Boolean((row.panelDomain || row.vpnDomain || row.ip) && row.agentPort);
  if ((row.isMaster || row.id === "local-01") && !hasRemoteChannel) {
    return { ...empty, skipped: true };
  }
  const res = await nodeRpc(row, "net.probe", { targets, count: 8 }, { timeoutMs: 45_000 });
  if (!res.ok) {
    patch(row.id, (cur) => ({ ...cur, probe: empty }));
    return empty;
  }

  const d = (res.data ?? {}) as Record<string, unknown> & { node?: Record<string, unknown> };
  const src = (d.node && typeof d.node === "object" ? d.node : d) as Record<string, unknown>;
  const probe: ProbeResult = {
    ok: !!src.ok,
    results: Array.isArray(src.results) ? (src.results as ProbeTargetResult[]) : [],
    avgMs: Number(src.avgMs ?? 0),
    lossPct: Number(src.lossPct ?? 0),
    jitterMs: Number(src.jitterMs ?? 0),
    measuredAt: Number(src.measuredAt ?? Date.now()),
  };
  patch(row.id, (cur) => trend({ ...cur, probe }));
  return probe;
}

/**
 * "What's my ping to this node?" — timed round trips from this browser to the
 * node's agent (through the TLS-pinned RPC proxy). Includes the proxy hop, so
 * it is an honest end-to-end control-plane latency, not a synthetic number.
 */
export async function measurePanelRtt(row: NodeRow, samples = 5): Promise<PanelRtt> {
  const times: number[] = [];
  let fails = 0;
  let lastErr = "";
  // Fired in parallel: five sequential probes against a slow node used to take
  // as long as five full timeouts.
  const settled = await Promise.allSettled(
    Array.from({ length: samples }, async () => {
      const t0 = performance.now();
      const res = await nodeRpc(row, "ping", {});
      return { ok: res.ok, dt: performance.now() - t0, err: res.detail };
    }),
  );
  for (const s of settled) {
    if (s.status === "fulfilled" && s.value.ok) times.push(s.value.dt);
    else {
      fails++;
      lastErr = s.status === "fulfilled" ? s.value.err : String((s.reason as Error)?.message ?? "error");
    }
  }

  const rtt: PanelRtt = times.length
    ? {
        ok: true,
        minMs: Math.round(Math.min(...times)),
        avgMs: Math.round(times.reduce((a, b) => a + b, 0) / times.length),
        maxMs: Math.round(Math.max(...times)),
        jitterMs: Math.round(Math.max(...times) - Math.min(...times)),
        lossPct: Math.round((fails / samples) * 100),
        samples,
        measuredAt: Date.now(),
      }
    : {
        ok: false, minMs: 0, avgMs: 0, maxMs: 0, jitterMs: 0, lossPct: 100,
        samples, measuredAt: Date.now(), error: lastErr || "no reply",
      };
  patch(row.id, (cur) => ({ ...cur, rtt }));
  return rtt;
}

/**
 * Single 0–100 "how good is this node" score from the measurements we have.
 * Latency and loss dominate (they are what a user feels), throughput and
 * jitter refine it. Returns null when nothing has been measured yet.
 */
export function nodeQuality(b: NodeBench): { score: number; grade: string; label: string } | null {
  const probe = b.probe;
  const bench = b.bench;
  if (!probe && !bench) return null;
  let score = 100;
  if (probe) {
    score -= Math.min(40, Math.max(0, (probe.avgMs - 20) * 0.35));
    score -= Math.min(35, probe.lossPct * 7);
    score -= Math.min(10, probe.jitterMs * 0.8);
  }
  if (bench?.capacity) {
    const m = bench.capacity.usableMbps;
    score -= m >= 500 ? 0 : m >= 200 ? 3 : m >= 100 ? 7 : m >= 50 ? 14 : 22;
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  const grade = score >= 90 ? "A" : score >= 78 ? "B" : score >= 62 ? "C" : score >= 45 ? "D" : "F";
  const label =
    score >= 90 ? "Excellent" : score >= 78 ? "Good" : score >= 62 ? "Fair" : score >= 45 ? "Poor" : "Bad";
  return { score, grade, label };
}

export function fmtMbps(v: number): string {
  if (!v) return "—";
  return v >= 1000 ? `${(v / 1000).toFixed(2)} Gbps` : `${v.toFixed(v < 10 ? 1 : 0)} Mbps`;
}

// ---------------------------------------------------------------------------
// Delivery planner
//
// A node's measured line rate is not the same as what you can sell. VPN users
// are bursty: they hold a session open but only pull their full allowance for a
// few seconds at a time. The industry answer is an oversubscription (contention)
// ratio — how many subscribers you put behind one "slot" of real bandwidth.
//
//   300 Mbps line ÷ 3 Mbps per user   = 100 users at full tilt (no contention)
//   × 20 contention                   = 2 000 subscribers sellable
//   = 6 000 Mbps of advertised bandwidth on a 300 Mbps line
//
// Everything below is derived from the *measured* usable Mbps, so the plan
// tracks reality instead of the provider's brochure number.
// ---------------------------------------------------------------------------

// Capacity math moved server-side: the single implementation now lives in
// `fleet-math.ts` so the panel server, the 24/7 worker and the browser all
// agree. Re-exported here for the existing call sites.
export { planDelivery, type DeliveryPlan } from "./fleet-math";

// ---------------------------------------------------------------------------
// Bulk "Benchmark All Nodes" — sequential, per-node fault-isolated.
//
// Ping/latency + throughput come from the existing probe/speedtest RPCs.
// CPU/RAM/disk are not re-measured here (there is no dedicated RPC for it);
// instead the caller hands in the node's own most recent heartbeat snapshot
// (real numbers the node already reported), which we store alongside the
// benchmark so the history/health-score views have a CPU/RAM/disk point
// coincident with the throughput sample.
// ---------------------------------------------------------------------------

export interface SysSample {
  cpu: number;
  ram: number;
  disk: number;
  measuredAt: number;
}

export interface BenchProgress {
  nodeId: string;
  index: number;
  total: number;
  phase: "probe" | "speedtest" | "sys" | "done" | "error";
  ok?: boolean;
  detail?: string;
}

/** Record a real, node-reported CPU/RAM/disk sample against a node's bench row. */
export function recordSysSample(nodeId: string, sample: SysSample) {
  patch(nodeId, (cur) => ({ ...cur, sys: sample }));
}

/**
 * Full per-node benchmark: latency/loss probe, throughput speedtest, and (if
 * supplied) a CPU/RAM/disk snapshot from the live heartbeat. Every step is
 * isolated in its own try/catch — a node that fails one measurement still
 * gets the others recorded, and the run never throws.
 */
export async function runFullBenchmark(
  row: NodeRow,
  opts?: { bytes?: SpeedtestPreset | number; sys?: SysSample; onStep?: (phase: BenchProgress["phase"], ok: boolean, detail?: string) => void },
): Promise<{ probe?: ProbeResult; bench?: BenchResult; sys?: SysSample; failed: string[] }> {
  const failed: string[] = [];
  let probe: ProbeResult | undefined;
  let bench: BenchResult | undefined;

  try {
    probe = await probeNodeNetwork(row);
    // A skipped probe (panel's own box) is a finished, informational state.
    const okStep = probe.ok || probe.skipped === true;
    opts?.onStep?.("probe", okStep, okStep ? undefined : "probe failed");
    if (!okStep) failed.push("probe");
  } catch (e) {
    failed.push("probe");
    opts?.onStep?.("probe", false, e instanceof Error ? e.message : "probe error");
  }

  try {
    const bytes = typeof opts?.bytes === "number" ? opts.bytes : SPEEDTEST_PRESETS[opts?.bytes ?? "light"];
    bench = await runNodeSpeedtest(row, bytes);
    // A busy or slow box (fresh install, saturated uplink) can miss the first
    // measurement. Retry once with the cheapest payload before calling it a
    // failure — the benchmark is informational and must never read as broken
    // just because the node was busy for a moment.
    if (!bench.ok && bench.downMbps <= 0) {
      await new Promise((res) => setTimeout(res, 4_000));
      const retry = await runNodeSpeedtest(row, SPEEDTEST_PRESETS.light);
      if (retry.ok || retry.downMbps > 0) bench = retry;
    }
    const okStep = bench.ok || bench.downMbps > 0;
    opts?.onStep?.("speedtest", okStep, okStep ? undefined : bench.error);
    if (!okStep) failed.push("speedtest");
  } catch (e) {
    failed.push("speedtest");
    opts?.onStep?.("speedtest", false, e instanceof Error ? e.message : "speedtest error");
  }


  if (opts?.sys) {
    try {
      recordSysSample(row.id, opts.sys);
      opts?.onStep?.("sys", true);
    } catch {
      failed.push("sys");
      opts?.onStep?.("sys", false, "could not store sys sample");
    }
  }

  return { probe, bench, sys: opts?.sys, failed };
}

export interface BulkBenchmarkResult {
  nodeId: string;
  ok: boolean;
  failed: string[];
}

/**
 * Benchmarks every node one at a time (parallel runs would contend for the
 * asker's own bandwidth and skew every result low). One node's total failure
 * — RPC timeout, offline agent, thrown exception — is caught and recorded,
 * then the run continues to the next node.
 */
export async function benchmarkAllNodes(
  rows: NodeRow[],
  opts?: {
    bytes?: SpeedtestPreset | number;
    sysByNodeId?: Record<string, SysSample | undefined>;
    onProgress?: (p: BenchProgress) => void;
    signal?: { cancelled: boolean };
  },
): Promise<BulkBenchmarkResult[]> {
  const out: BulkBenchmarkResult[] = [];
  const total = rows.length;
  for (let i = 0; i < rows.length; i++) {
    if (opts?.signal?.cancelled) break;
    const row = rows[i];
    try {
      const { failed } = await runFullBenchmark(row, {
        bytes: opts?.bytes,
        sys: opts?.sysByNodeId?.[row.id],
        onStep: (phase, ok, detail) => opts?.onProgress?.({ nodeId: row.id, index: i, total, phase, ok, detail }),
      });
      opts?.onProgress?.({ nodeId: row.id, index: i, total, phase: "done", ok: failed.length === 0 });
      out.push({ nodeId: row.id, ok: failed.length === 0, failed });
    } catch (e) {
      const detail = e instanceof Error ? e.message : "unknown error";
      opts?.onProgress?.({ nodeId: row.id, index: i, total, phase: "error", ok: false, detail });
      out.push({ nodeId: row.id, ok: false, failed: ["probe", "speedtest"] });
    }
  }
  return out;
}
