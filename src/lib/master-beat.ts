// Master-node telemetry bridge.
//
// Remote nodes push real counters to /api/public/node-heartbeat, but the master
// (the panel VPS itself) runs in-process and never sends a heartbeat. That made
// the master card show empty telemetry and left its traffic out of the fleet
// graphs on the dashboard. Here we synthesize a beat for the master from the
// panel's own real endpoints (/system/status + /system/totals) so it is treated
// exactly like any other reporting node.

import { api } from "@/lib/api";
import { listNodes } from "@/lib/nodes-store";

export interface MasterBeat {
  lastSeenAt: number;
  cpu: number;
  ram: number;
  disk: number;
  nicIn?: number;
  nicOut?: number;
  rxBytes?: number;
  txBytes?: number;
  vpnSessions?: number;
  ip?: string;
  version?: string;
  /** Installer-configured domains for the panel box (local node). */
  vpnDomain?: string;
  panelDomain?: string;
  /** Same contract the node agent uses: users seen with real traffic this beat. */
  onlineUsers?: string[];
  /** Per-user bytes moved since the previous beat, keyed by username. */
  userDelta?: Record<string, number>;

  statsSource?: string;
  /** Connected clients (user · ip · protocol), same contract as node agents. */
  sessions?: Array<{ user: string; ip: string; protocol: string; transport: string; service: string; since: number }>;
  vpsRxBytes?: number;
  vpsTxBytes?: number;
  vpsNicIn?: number;
  vpsNicOut?: number;
  /** Real NIC inventory for the panel VPS, same shape as the node agent's. */
  nics?: Array<{
    name: string; up?: boolean; speedMbps?: number; mtu?: number; duplex?: string; ip?: string;
    rxBytes?: number; txBytes?: number; rxBps?: number; txBps?: number;
    errIn?: number; errOut?: number; dropIn?: number; dropOut?: number;
  }>;
  /** Real hardware inventory of the panel VPS. */
  cores?: number;
  ramTotalBytes?: number;
  ramUsedBytes?: number;
  diskTotalBytes?: number;
  diskUsedBytes?: number;
  /** Seconds since boot, same field a remote agent reports. */
  uptimeSec?: number;

}

let cache: { at: number; value: Record<string, MasterBeat> } = { at: 0, value: {} };
const CACHE_MS = 4000;

// Shared per-user cumulative usage baseline (Task 2). Kept server-side via
// /api/public/master-baseline so every admin tab and every fresh page load
// computes deltas against the SAME baseline. Local Map is just a
// last-known-good cache; the authoritative copy is on the server.
const lastUserUsage = new Map<string, number>();
let seededUserUsage = false;
let baselineHydrated = false;
/** When per-user usage was last sampled, for VPN rate math. */
let lastSampleAt = 0;

async function hydrateBaseline(): Promise<void> {
  if (baselineHydrated) return;
  baselineHydrated = true; // set optimistically — one attempt per tab load
  try {
    const res = await fetch("/api/public/master-baseline", { cache: "no-store", credentials: "include" });
    if (!res.ok) return;
    const body = (await res.json()) as { usage?: Record<string, number>; at?: number };
    for (const [k, v] of Object.entries(body.usage ?? {})) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) lastUserUsage.set(k, n);
    }
    // Any hydrated entries count as a "seed": deltas against zero would
    // otherwise fire the moment this tab loads.
    if (lastUserUsage.size > 0) seededUserUsage = true;
    if (body.at) lastSampleAt = Number(body.at) || lastSampleAt;
  } catch { /* offline / preview — first-tab-of-day behaviour is fine */ }
}

async function persistBaseline(now: number): Promise<void> {
  try {
    const usage: Record<string, number> = {};
    for (const [k, v] of lastUserUsage) usage[k] = v;
    // Fire-and-forget — a lost POST just means the next tab will re-seed.
    void fetch("/api/public/master-baseline", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ usage, at: now }),
    }).catch(() => {});
  } catch { /* ignore */ }
}


/** Real beat for the master node, or {} when there is no master / no data. */
export async function fetchMasterBeat(): Promise<Record<string, MasterBeat>> {
  if (typeof window === "undefined") return {};
  const now = Date.now();
  if (now - cache.at < CACHE_MS) return cache.value;

  // The panel box is the master row on a fresh panel, and `local-01` after the
  // installer demotes it. Both are the same machine: without the second lookup
  // the local node card lost its telemetry (version, uptime, sessions) the
  // moment the demotion happened, while remote nodes kept theirs.
  const nodes = listNodes();
  const master = nodes.find((n) => n.isMaster) ?? nodes.find((n) => n.id === "local-01");
  if (!master) return {};


  // Load the shared baseline before the first delta computation so a fresh
  // tab does not report a full day of usage as "just now".
  await hydrateBaseline();

  try {
    const [status, totals, live, accounts, settings, ver] = await Promise.all([
      api.system.status(),
      api.system.totals().catch(() => null),
      api.connections.list().catch(() => []),
      // This must be a complete authoritative snapshot. Never turn a failed
      // account read into []: posting that fallback would erase master-node
      // usage until the next successful refresh.
      api.accounts.list(),
      // Domains the installer recorded for this box, so the local node stops
      // advertising a bare IP in its host card and config links.
      api.settings.get().catch(() => null),
      // Version + uptime so the local node card shows the same details as a
      // remote node instead of blank fields.
      api.system.version().catch(() => null),
    ]);


    // VPN-only accounting: the authoritative cumulative figure for the master
    // is the sum of every account's measured usage (Xray + SSH + ZiVPN), NOT
    // /system/totals, which counts the physical interface (OS, panel, backups).
    const accounted = (accounts ?? []).reduce((sum, a) => sum + Math.max(0, Number(a.localUsedBytes ?? 0)), 0);

    // The master does not run the remote node reporter. Mirror its authoritative
    // database counters into the same protocol-scoped fleet ledger so a local
    // SSH account (including one sharing its username with Xray) is displayed
    // exactly like an account on any remote node.
    void fetch("/api/public/master-user-usage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        nodeId: master.id,
        // NO direction share is sent. The panel's legacy per-account counters
        // (accounts.local_used_bytes) are totals only, and the physical NIC
        // ratio is not VPN direction — using it shaped every master account's
        // download/upload from OS + panel + backup traffic. Undirected bytes
        // are recorded as unattributed server-side instead of being invented.
        accounts: (accounts ?? []).map((a) => ({
          // The account id is the stable identity every ledger is keyed by.
          // The username is only carried along for legacy readers.
          accountId: a.id,
          username: a.username,
          protocol: a.protocol,
          usedBytes: Math.max(0, Number(a.localUsedBytes ?? 0)),
        })),
      }),
    }).catch(() => {});
    // Keep the raw VPS interface totals available, clearly separated.
    const vpsRxBytes = Math.max(0, Number(totals?.rxBytes ?? 0));
    const vpsTxBytes = Math.max(0, Number(totals?.txBytes ?? 0));
    const nicTotal = vpsRxBytes + vpsTxBytes;
    // Direction share of the physical interface. Used ONLY for the NIC speed
    // readout below — never to shape VPN usage, which has no per-direction
    // source on the master.
    const txShare = nicTotal > 0 ? vpsTxBytes / nicTotal : 0;
    // VPN direction is unknown on the master: the panel's per-account counters
    // are totals. Report no direction rather than splitting `accounted` by the
    // NIC ratio (that is NIC traffic masquerading as VPN direction).
    let txBytes = 0;
    let rxBytes = 0;


    // ─── per-user stats, same contract as node/agent/xray_stats.py ───────────
    // Deltas come from the panel's own per-account counters, compared against
    // the SHARED server-side baseline. First-ever tab seeds the baseline; any
    // later tab (or a page reload) starts producing correct deltas
    // immediately because hydrateBaseline() ran above.
    //
    // Keyed by ACCOUNT ID, exactly like the remote agents report: a deleted
    // username that is created again is a different account id, so it starts
    // from zero instead of inheriting the previous holder's baseline.
    const userDelta: Record<string, number> = {};
    for (const acct of accounts ?? []) {
      const id = String(acct.id ?? "").trim() || String(acct.username ?? "").trim();
      if (!id) continue;
      const total = Math.max(0, Number(acct.localUsedBytes ?? 0));
      const group = acct.protocol === "ssh" ? "ssh" : acct.protocol === "zivpn" ? "zivpn" : "xray";
      const key = `${group}:${id}`;
      const prev = lastUserUsage.get(key);
      lastUserUsage.set(key, total);
      if (!seededUserUsage || prev === undefined) continue;
      const moved = total - prev;
      if (moved > 0) userDelta[id] = (userDelta[id] ?? 0) + moved;
    }

    seededUserUsage = true;
    // Push the fresh baseline back to the server so other tabs / a browser
    // reload pick up from here instead of restarting at zero.
    void persistBaseline(now);

    // Online = a user that actually moved bytes this beat, or holds a live
    // session on the panel. Zero traffic + no session ⇒ not online (no fakes).
    const localSessions = live.filter((connection) =>
      !connection.nodeIds?.length || connection.nodeIds.includes(master.id) ||
      connection.nodeIds.includes("local-01"),
    );
    const sessionUsers = localSessions
      .map((c) => String(c.username ?? "").trim())
      .filter(Boolean);
    const onlineUsers = Array.from(new Set([...sessionUsers, ...Object.keys(userDelta)]));
    const sessions = onlineUsers.length;
    // VPN throughput comes from real accounted per-user bytes moved since the
    // previous poll — NOT the VPS network interface, which also carries panel,
    // backup and OS traffic.
    const movedBytes = Object.values(userDelta).reduce((s, v) => s + Math.max(0, v), 0);
    const elapsedSec = lastSampleAt ? Math.max(1, (now - lastSampleAt) / 1000) : 0;
    lastSampleAt = now;
    const vpnBps = elapsedSec > 0 && movedBytes > 0 ? Math.round((movedBytes * 8) / elapsedSec) : 0;

    const nics = Array.isArray(status.nics) ? status.nics : [];
    const nicRxBps = nics.reduce((sum, n) => sum + Math.max(0, Number(n.rxBps ?? 0)), 0);
    const nicTxBps = nics.reduce((sum, n) => sum + Math.max(0, Number(n.txBps ?? 0)), 0);
    const statusRxBps = Math.max(0, Number(status.netRxMbps ?? 0) * 1_000_000);
    const statusTxBps = Math.max(0, Number(status.netTxMbps ?? 0) * 1_000_000);

    const beat: MasterBeat = {
      lastSeenAt: now,
      cpu: Math.round(status.cpuPercent ?? 0),
      ram: Math.round(status.memoryPercent ?? 0),
      disk: Math.round(status.diskPercent ?? 0),
      // Idle master must read exactly 0 b/s, like the node agent clamps.
      // DISPLAY ONLY: the master has no per-direction VPN counter, so the live
      // needle is shaped by the interface share. These two fields are never
      // read by any accounting path — usage comes solely from the cumulative
      // per-account ledger — so no invented direction reaches the books.
      nicOut: sessions > 0 ? Math.round(vpnBps * txShare) : 0,
      nicIn: sessions > 0 ? Math.max(0, vpnBps - Math.round(vpnBps * txShare)) : 0,


      rxBytes,
      txBytes,
      vpsRxBytes,
      vpsTxBytes,
      // Raw server NIC speed is separate from VPN speed. This is the value the
      // node detail NIC card should show for the local/master box.
      vpsNicIn: nicRxBps || statusRxBps,
      vpsNicOut: nicTxBps || statusTxBps,
      nics,
      cores: Number((status as { cores?: number }).cores ?? 0),
      ramTotalBytes: Math.round(Number(status.memoryTotalMb ?? 0) * 1024 * 1024),
      ramUsedBytes: Math.round(Number(status.memoryUsedMb ?? 0) * 1024 * 1024),
      diskTotalBytes: Math.round(Number(status.diskTotalGb ?? 0) * 1024 ** 3),
      diskUsedBytes: Math.round(Number(status.diskUsedGb ?? 0) * 1024 ** 3),
      vpnSessions: sessions,
      ip: status.ipv4,
      onlineUsers,
      userDelta,
      // Full session detail for the master, exactly like a remote node reports.
      sessions: localSessions.map((c) => ({
        user: String(c.username ?? ""),
        ip: String(c.ip ?? ""),
        protocol: String(c.protocol ?? "xray"),
        transport: "",
        service: c.protocol === "ssh" ? "ssh" : c.protocol === "zivpn" ? "zivpn" : "xray",
        since: c.connectedAt ? Math.floor(new Date(c.connectedAt).getTime() / 1000) : Math.floor(now / 1000),
      })),
      statsSource: "panel",
      uptimeSec: Math.max(0, Number(status.uptimeSeconds ?? 0)),
      version: String(ver?.version ?? "").trim() || undefined,

      vpnDomain: String(
        settings?.localNodeVpnDomain
        || settings?.vpnDomain
        || (settings?.vpnUsePanelDomain ? settings?.domain : "")
        || "",
      ).trim().toLowerCase(),
      panelDomain: String(settings?.localNodePanelDomain ?? settings?.domain ?? "").trim().toLowerCase(),
    };

    cache = { at: now, value: { [master.id]: beat } };
    return cache.value;
  } catch {
    return cache.value;
  }
}

/** Merge the master beat into a heartbeat map without clobbering real agents. */
export async function withMasterBeat<T extends Record<string, unknown>>(beats: T): Promise<T> {
  const extra = await fetchMasterBeat();
  const out: Record<string, unknown> = { ...beats };
  for (const [id, beat] of Object.entries(extra)) {
    // The local/master node is not a remote agent. If an old/stale heartbeat uses
    // the same id, it must not block the live system-status bridge; otherwise the
    // page falls back to provider-plan specs (2 CPU / 4 GB / 40 GB) and no NICs.
    const prev = out[id];
    const prevRow = prev && typeof prev === "object" ? (prev as Record<string, unknown>) : null;
    // A real node agent runs on the panel box (single-server installs report
    // it as local-01). Its own fresh beat is the truth — real services, real
    // per-user usage — so the synthesized panel bridge must not overwrite it.
    if (
      prevRow &&
      prevRow.statsSource !== undefined &&
      prevRow.statsSource !== "panel" &&
      Date.now() - Number(prevRow.lastSeenAt ?? 0) < 120_000
    ) continue;
    // The backend scheduler now publishes the master's own beat every tick, so
    // usage is recorded with no tab open. When that fresh server-side beat is
    // present it owns the accounting fields — this browser bridge must not also
    // contribute deltas, or the same bytes would be counted twice.
    const backendOwnsUsage =
      prevRow?.statsSource === "panel" &&
      Date.now() - Number(prevRow?.lastSeenAt ?? 0) < 30_000;
    const merged: Record<string, unknown> = { ...(prevRow ?? {}), ...beat };
    if (backendOwnsUsage) {
      for (const key of ["userDelta", "onlineUsers", "vpnSessions", "rxBytes", "txBytes", "nicIn", "nicOut"]) {
        merged[key] = prevRow?.[key];
      }
    }
    out[id] = merged;
  }
  return out as T;
}

