// Server-owned node registry sync from heartbeats.
//
// The panel server is the only writer of beat-derived node facts (last seen,
// service health, install-complete flip, version, ip/port, discovered nodes).
// This used to run in every admin browser and was written back to the server,
// so the registry only moved while a tab was open and a stale tab could undo
// what the server knew. Browsers now only read the registry.

import { kvGet, kvPut } from "@/lib/panel-store.server";
import { newestSemver } from "@/lib/version-order";
import { isNodeTombstoned } from "@/lib/node-tombstone.server";

const NODES_KEY = "panel:kv:nodes.v1";
const BROWSER_DELETED_KEY = "panel:kv:nodes.deleted.v1";
/** Persist a bare lastSeenAt advance at most this often (the live feed is fresher). */
const SEEN_WRITE_MS = 15_000;
const TICK_MS = 10_000;

const CORE_SERVICES = ["xray", "ssh", "zivpn"] as const;

export type RegistryBeat = {
  lastSeenAt?: number;
  installed?: boolean;
  version?: string;
  agentPort?: number;
  ip?: string;
  fingerprint?: string;
  vpnDomain?: string;
  panelDomain?: string;
  services?: Record<string, { installed?: boolean; running?: boolean } | undefined>;
};

type Row = Record<string, any> & { id: string };

export function downServicesFromBeat(services?: RegistryBeat["services"] | null): string[] {
  if (!services) return [];
  return CORE_SERVICES.filter((s) => {
    const st = services[s];
    return !!st && st.installed === true && st.running !== true;
  });
}

function discoveredRow(id: string, b: RegistryBeat, now: number): Row {
  const seen = Number(b.lastSeenAt) || now;
  const fingerprint = /^[0-9a-f]{64}$/i.test(b.fingerprint ?? "") ? String(b.fingerprint).toLowerCase() : "";
  const seq = /(\d{1,3})$/.exec(id);
  const isLocal = id === "local-01";
  return {
    id,
    uuid: globalThis.crypto?.randomUUID?.() ?? `${now.toString(16)}-${Math.random().toString(16).slice(2)}`,
    country: isLocal ? "XX" : (/^([a-z]{2})-/i.exec(id)?.[1] ?? "XX").toUpperCase(),
    city: isLocal ? "local" : (/^[a-z]{2}-([a-z]{2,4})-/i.exec(id)?.[1] ?? "node").toLowerCase(),
    seq: seq ? Number(seq[1]) || 1 : 1,
    tag: isLocal ? "Local Node" : id,
    ip: b.ip || "",
    panelDomain: (b.panelDomain || "").trim().toLowerCase(),
    vpnDomain: (b.vpnDomain || "").trim().toLowerCase(),
    agentPort: Number(b.agentPort) || 0,
    allowedPanelIps: [],
    bearerSecret: "",
    mTlsFingerprint: fingerprint,
    protocols: ["ssh", "xray", "zivpn"],
    xrayTransports: [
      "vless-ws", "vless-xhttp", "vless-httpupgrade", "vless-tcp", "vless-grpc", "vless-reality-tcp", "vless-reality-xhttp",
      "vmess-ws", "vmess-xhttp", "vmess-httpupgrade", "vmess-tcp", "vmess-grpc",
      "trojan-ws", "trojan-xhttp", "trojan-httpupgrade", "trojan-tcp", "trojan-grpc",
    ],
    xhttpMode: ["auto", "packet-up", "stream-up", "stream-one"],
    trafficLimitGiB: 0,
    trafficUsedBytes: 0,
    status: "enabled",
    lastSeenAt: seen,
    installedAt: b.installed ? seen : null,
    downServices: downServicesFromBeat(b.services),
    lastError: "",
    version: b.version || "node-1",
    isMaster: false,
    // An installed, beating node is provisioned (see node-beat-sync history).
    provisioned: true,
    createdAt: now,
  };
}

/**
 * Pure fold of live beats into registry rows. Returns the next rows and
 * whether anything worth persisting changed.
 *
 * Pin rule: a beat may fill an EMPTY fingerprint (first enrollment) but never
 * replace an existing one — a changed certificate needs the explicit,
 * verified Force re-pin flow.
 */
export function foldBeatsIntoRegistry(
  rows: Row[],
  beats: Record<string, RegistryBeat | undefined>,
  opts: { isDeleted?: (id: string) => boolean; now?: number; seenWriteMs?: number } = {},
): { rows: Row[]; changed: boolean } {
  const now = opts.now ?? Date.now();
  const seenWriteMs = opts.seenWriteMs ?? SEEN_WRITE_MS;
  const isDeleted = opts.isDeleted ?? (() => false);
  let changed = false;
  const known = new Set(rows.map((r) => r.id));
  const discovered = Object.entries(beats)
    .filter(([id, b]) => !!b && !known.has(id) && !!b.installed && !isDeleted(id))
    .map(([id, b]) => discoveredRow(id, b as RegistryBeat, now));
  if (discovered.length) changed = true;

  const next = [...rows, ...discovered].map((r) => {
    const b = beats[r.id];
    if (!b) return r;
    const beatAt = Number(b.lastSeenAt) || 0;
    const patch: Row = { id: r.id };
    let material = false;

    const down = downServicesFromBeat(b.services);
    if ((r.downServices ?? []).join(",") !== down.join(",")) { patch.downServices = down; material = true; }
    if (b.installed && (r.installedAt === null || r.installedAt === undefined)) { patch.installedAt = beatAt || now; material = true; }
    if (b.installed && r.provisioned === false) { patch.provisioned = true; material = true; }
    const version = newestSemver(r.version, b.version);
    if (version && version !== r.version) { patch.version = version; material = true; }
    if (b.agentPort && Number(b.agentPort) !== Number(r.agentPort)) { patch.agentPort = Number(b.agentPort); material = true; }
    if (b.ip && b.ip !== r.ip) { patch.ip = b.ip; material = true; }
    // Domains: only ever fill a blank field — an admin edit always wins.
    if (!String(r.vpnDomain ?? "").trim() && b.vpnDomain) { patch.vpnDomain = b.vpnDomain.trim().toLowerCase(); material = true; }
    if (!String(r.panelDomain ?? "").trim() && b.panelDomain) { patch.panelDomain = b.panelDomain.trim().toLowerCase(); material = true; }
    const fp = /^[0-9a-f]{64}$/i.test(b.fingerprint ?? "") ? String(b.fingerprint).toLowerCase() : "";
    if (fp && !String(r.mTlsFingerprint ?? "").trim()) { patch.mTlsFingerprint = fp; material = true; }
    if (material && r.lastError && r.status !== "disabled") patch.lastError = "";

    const prevSeen = Number(r.lastSeenAt) || 0;
    const seenMoved = beatAt > prevSeen;
    if (!material && !(seenMoved && beatAt - prevSeen >= seenWriteMs)) return r;
    if (seenMoved) patch.lastSeenAt = beatAt;
    changed = true;
    return { ...r, ...patch };
  });
  return { rows: next, changed };
}

function deletedChecker(): (id: string) => boolean {
  const browser = kvGet(BROWSER_DELETED_KEY);
  const map = browser && typeof browser === "object" && !Array.isArray(browser) ? (browser as Record<string, unknown>) : {};
  return (id) => !!map[id] || isNodeTombstoned(id);
}

function readRows(): Row[] {
  const v = kvGet(NODES_KEY);
  return Array.isArray(v) ? (v as Row[]).filter((r) => r && typeof r.id === "string") : [];
}

/** Re-apply server-owned beat facts to a registry blob a browser is saving. */
export function reapplyBeatFacts(value: unknown, beats: Record<string, RegistryBeat | undefined>): unknown {
  if (!Array.isArray(value)) return value;
  // seenWriteMs 0: always keep the freshest lastSeenAt the server knows.
  return foldBeatsIntoRegistry(value as Row[], beats, { isDeleted: deletedChecker(), seenWriteMs: 0 }).rows;
}

/** One pass: fold the live beats held by this process into the stored registry. */
export async function runRegistryBeatSync(): Promise<boolean> {
  const { readFleetBeats } = await import("@/lib/agent-beats.server");
  const beats = readFleetBeats() as unknown as Record<string, RegistryBeat>;
  if (!Object.keys(beats).length) return false;
  const rows = readRows();
  const { rows: next, changed } = foldBeatsIntoRegistry(rows, beats, { isDeleted: deletedChecker() });
  if (!changed) return false;
  const wrote = kvPut(NODES_KEY, next);
  if (wrote) {
    try {
      const { projectNodeRows } = await import("@/lib/db/registry-project.server");
      projectNodeRows(next as any);
    } catch { /* projection is best effort */ }
  }
  return !!wrote;
}

const g = globalThis as unknown as { __registryBeatSyncTimer?: ReturnType<typeof setInterval> };

/** Start the browser-independent registry sync. Idempotent across HMR. */
export function startRegistryBeatSync(): void {
  if (g.__registryBeatSyncTimer) return;
  let running = false;
  let lastBenchAt = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runRegistryBeatSync(); }
    catch (err) { console.warn("[registry-sync] pass failed:", err); }
    try {
      const { runSpeedSample } = await import("@/lib/speed-history.server");
      await runSpeedSample();
    } catch (err) { console.warn("[registry-sync] speed sample failed:", err); }
    if (Date.now() - lastBenchAt >= 60_000) {
      lastBenchAt = Date.now();
      try { await runBenchHarvest(); }
      catch (err) { console.warn("[registry-sync] bench harvest failed:", err); }
    }
    running = false;
  };
  const timer = setInterval(() => void tick(), TICK_MS);
  (timer as unknown as { unref?: () => void }).unref?.();
  g.__registryBeatSyncTimer = timer;
}

// ── node self-benchmarks (server harvest) ────────────────────────────────
// Remote nodes benchmark themselves and report it in the heartbeat. The server
// copies finished results into the shared benchmark store; browsers only read.

export const BENCH_STORE_KEY = "grvpn.node.bench.v1";
const BENCH_HISTORY = 40;

type BeatBench = {
  ok?: boolean; state?: string; measuredAt?: number; downMbps?: number; upMbps?: number;
  linkMbps?: number; iface?: string; capacity?: unknown; error?: string;
};
type BenchRow = { bench?: Record<string, any>; probe?: { avgMs?: number; lossPct?: number }; history?: any[] } & Record<string, any>;

/** Pure: fold finished heartbeat benchmarks into the bench table (newer wins). */
export function mergeSelfBenches(
  table: Record<string, BenchRow>,
  beats: Record<string, { bench?: BeatBench | null } | undefined>,
  now = Date.now(),
): { table: Record<string, BenchRow>; changed: boolean } {
  let changed = false;
  const out = { ...table };
  for (const [id, beat] of Object.entries(beats)) {
    const own = beat?.bench;
    if (!own || own.state === "running" || own.state === "pending" || !own.measuredAt) continue;
    const b = {
      ok: !!own.ok && (Number(own.downMbps) > 0 || Number(own.upMbps) > 0),
      iface: String(own.iface ?? ""),
      linkMbps: Number(own.linkMbps ?? 0),
      downMbps: Number(own.downMbps ?? 0),
      upMbps: Number(own.upMbps ?? 0),
      capacity: own.capacity,
      measuredAt: Number(own.measuredAt),
      error: own.error ? String(own.error) : "",
    };
    const cur = out[id] ?? { history: [] };
    const prev = cur.bench;
    if (prev && Number(prev.measuredAt) >= b.measuredAt && (prev.ok || !b.ok)) continue;
    const next: BenchRow = { ...cur, bench: b };
    if (b.ok) {
      next.history = [
        ...(cur.history ?? []),
        { at: now, downMbps: b.downMbps, upMbps: b.upMbps, avgMs: cur.probe?.avgMs ?? 0, lossPct: cur.probe?.lossPct ?? 0 },
      ].slice(-BENCH_HISTORY);
    }
    out[id] = next;
    changed = true;
  }
  return { table: out, changed };
}

const gb = globalThis as unknown as { __serverBenchTable?: Record<string, BenchRow> };

/** Latest bench table the server knows (for capacity math). */
export function serverBenchTable(): Record<string, BenchRow> | undefined {
  return gb.__serverBenchTable;
}

export async function runBenchHarvest(): Promise<boolean> {
  const { readFleetBeats } = await import("@/lib/agent-beats.server");
  const beats = readFleetBeats() as unknown as Record<string, { bench?: BeatBench | null }>;
  if (!Object.keys(beats).length) return false;
  const repo = await import("@/lib/db/panel-state.repo.server");
  const [entries, revs] = await Promise.all([repo.loadEntries([BENCH_STORE_KEY]), repo.listRevs()]);
  let table: Record<string, BenchRow> = {};
  try {
    const parsed = entries[BENCH_STORE_KEY] ? JSON.parse(entries[BENCH_STORE_KEY]) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) table = parsed;
  } catch { /* corrupt copy — rebuilt from beats */ }
  const merged = mergeSelfBenches(table, beats);
  gb.__serverBenchTable = merged.table;
  if (!merged.changed) return false;
  const rev = revs[BENCH_STORE_KEY];
  // Revision-fenced like a browser save, so a concurrent admin speed test is
  // never overwritten; a refusal just retries on the next pass.
  const res = await repo.saveEntries(
    { [BENCH_STORE_KEY]: JSON.stringify(merged.table) },
    [],
    { base: rev === undefined ? {} : { [BENCH_STORE_KEY]: rev } },
  );
  if ((res?.changed ?? 0) > 0) repo.invalidatePanelStateCache();
  return (res?.changed ?? 0) > 0;
}
