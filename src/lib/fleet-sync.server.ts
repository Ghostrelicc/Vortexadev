// Background fleet synchronisation worker (server-side, browser-independent).
//
// Why this exists
// ---------------
// Presence ("who is connected right now", "which node", "since when") used to
// be computed inside the browser from the raw heartbeat feed. That made the
// panel's truth depend on an open tab:
//   • a fresh admin login rendered whatever localStorage last held, so every
//     account flashed "Online" until the first poll landed;
//   • nothing advanced while no tab was open, so offline transitions were only
//     discovered retroactively.
//
// This worker runs inside the panel process on a fixed timer, independent of
// any browser. It folds the node-pushed heartbeats into an authoritative
// snapshot (per-node status + per-(node,user) presence rows), keeps the last
// known data when a node goes quiet (marking it Offline rather than lying
// about its users), persists the snapshot so a panel restart resumes with real
// history, and serves it to every page through the existing feed endpoint.

import { kvGet, kvPut } from "@/lib/panel-store.server";
import { CONNECTION_TTL_MS, PRESENCE_GRACE_MS } from "@/lib/connection-freshness";

export interface SyncPresenceRow {
  accountId?: string;
  nodeId: string;
  user: string;
  /** Protocol group for this presence row. Prevents SSH/Xray username bleed. */
  service?: "ssh" | "zivpn" | "xray";
  /** Node the user is on right now; null once the session ended. */
  onlineNodeId: string | null;
  ip?: string;
  /** Every client IP the node listed for this account on its last beat. */
  ips?: string[];
  protocol?: string;
  /** epoch ms of the most recent observation */
  lastSeenAt: number;
  /** epoch ms the current/last session started */
  connectedAt?: number;
}

export interface SyncNodeStatus {
  nodeId: string;
  online: boolean;
  lastSeenAt: number;
  /** Users the node reported on its last accepted beat (empty once offline). */
  onlineUsers: string[];
  sessions: number;
}

export interface FleetSyncSnapshot {
  /** epoch ms of the last completed sync tick. */
  syncedAt: number;
  /** `${nodeId}::${username}` -> row */
  presence: Record<string, SyncPresenceRow>;
  nodeStatus: Record<string, SyncNodeStatus>;
  onlineUsers: string[];
  // Part 1: Shared data for pollers
  automationJournal?: any;
  quotaReport?: any;
  xrayUpdate?: any;
}

/** A node with live users beats every ~5 s. Past this it is Offline and its
 *  last claim about connected users is no longer treated as true.
 *  12 s (not 5.5 s) because a single late beat — normal network jitter — used
 *  to blank the node's whole user list for one tick, which is what made the
 *  status dot flap Online → Offline → Online a second later. */
const BEAT_TTL_MS = CONNECTION_TTL_MS;
/** How often the worker recomputes the snapshot, independent of browsers. */
const SYNC_MS = Math.max(100, Number(process.env.PANEL_FLEET_SYNC_MS ?? "") || 200);
/** Presence rows older than this are dropped so the map cannot grow forever. */
const PRESENCE_TTL_MS = 3 * 24 * 60 * 60 * 1000; // Reduced from 7d to 3d for 1000+ node RAM efficiency
/**
 * Grace period before a user is shown as disconnected.
 *
 * A single missed beat (mobile handover, app backgrounding, a node reload)
 * used to flip the status dot to Offline instantly and restart the session
 * clock the moment the client came back — the panel looked like it was
 * flapping. A session is now only declared over once nothing has reported
 * the user for 15 s, which is well past a normal reconnect.
 */
const OFFLINE_GRACE_MS = PRESENCE_GRACE_MS; // one window shared with the browser presence store
/** Snapshot writes are throttled — the tick is cheap, disk I/O is not. */
const PERSIST_MS = 30_000;
const KV_KEY = "fleetSync.v1";

export interface FleetSyncSource {
  beats: Record<string, RawBeat>;
  fleetIps: Record<
    string,
    { ips?: string[]; devices?: { ip: string; nodes?: string[]; at: number }[] }
  >;
}

export interface RawBeat {
  lastSeenAt?: number;
  onlineUsers?: string[];
  sessions?: Array<{ accountId?: string; user?: string; ip?: string; protocol?: string; since?: number }>;
}

const g = globalThis as unknown as {
  __fleetSync?: FleetSyncSnapshot;
  __fleetSyncTimer?: ReturnType<typeof setInterval>;
  __fleetSyncPersistAt?: number;
};

if (!g.__fleetSync) {
  let restored: FleetSyncSnapshot | null = null;
  try {
    const raw = kvGet(KV_KEY) as FleetSyncSnapshot | undefined;
    if (raw && typeof raw === "object" && raw.presence) {
      // Never resurrect "online" across a restart: the panel has not heard
      // from any node yet, so every row starts as last-known-offline.
      const presence: Record<string, SyncPresenceRow> = {};
      for (const [k, r] of Object.entries(raw.presence)) {
        if (!r?.user || !r?.nodeId) continue;
        presence[k] = { ...r, onlineNodeId: null, ip: undefined };
      }
      restored = { syncedAt: 0, presence, nodeStatus: {}, onlineUsers: [] };
    }
  } catch {
    /* no durable driver in this environment — start clean */
  }
  g.__fleetSync = restored ?? { syncedAt: 0, presence: {}, nodeStatus: {}, onlineUsers: [] };
}

const watcherState = (globalThis as any).__fleetWatcherState ??= {
  automationJournal: null,
  quotaReport: null,
  xrayUpdate: null,
  lastXrayCheck: 0,
  lastQuotaCheck: 0,
};
(globalThis as any).__fleetWatcherState = watcherState;

function ipFor(source: FleetSyncSource, user: string, nodeId: string): string | undefined {
  const row = source.fleetIps?.[user];
  if (!row) return undefined;
  const devices = row.devices ?? [];
  const onNode = devices.filter((d) => d.nodes?.includes(nodeId));
  const pick = (onNode.length ? onNode : devices)
    .slice()
    .sort((a, b) => (b.at || 0) - (a.at || 0))[0];
  return pick?.ip || row.ips?.[0];
}

type BeatPresenceSource = {
  sessions?: Array<{ accountId?: string; user?: string; ip?: string; protocol?: string; since?: number }>;
  onlineUsers?: string[];
};

/** Everyone a fresh beat lists as connected: detailed session rows PLUS the
 *  `onlineUsers` list. Using only `sessions` whenever it had any row dropped
 *  every Xray user the access log missed that beat (they were still in
 *  `onlineUsers`), which flipped them offline on the server. */
export function beatPresenceRows(beat: BeatPresenceSource | undefined): Array<{
  accountId: string; user: string; ip?: string; protocol?: string; since: number;
}> {
  const rows = Array.isArray(beat?.sessions) ? beat!.sessions! : [];
  const out = rows.map((r) => ({
    accountId: String(r.accountId ?? ""),
    user: String(r.user ?? ""),
    ip: r.ip,
    protocol: r.protocol,
    since: Number(r.since ?? 0),
  }));
  const known = new Set<string>();
  for (const r of out) {
    if (r.accountId) known.add(r.accountId);
    if (r.user) known.add(r.user);
  }
  for (const raw of beat?.onlineUsers ?? []) {
    const u = String(raw ?? "");
    if (!u || known.has(u)) continue;
    known.add(u);
    out.push({ accountId: u, user: u, ip: undefined, protocol: undefined, since: 0 });
  }
  return out;
}

/** One clean client address. Older nodes behind Cloudflare forwarded
 * "customer, cloudflare" chains and IPv4-mapped forms; the customer is first. */
export function normalizeClientIp(raw: string | undefined): string {
  let ip = String(raw ?? "").split(",")[0].trim();
  if (ip.toLowerCase().startsWith("::ffff:") && ip.includes(".")) ip = ip.slice(7);
  return ip;
}

function mergeIps(prev: string[] | undefined, raw: string | undefined): string[] | undefined {
  const out = [...(prev ?? [])];
  const ip = normalizeClientIp(raw);
  if (ip && !out.includes(ip)) out.push(ip);
  return out.length ? out : undefined;
}

/** Recompute the authoritative snapshot from the current heartbeat state. */
export function computeFleetSync(source: FleetSyncSource, now = Date.now()): FleetSyncSnapshot {
  const prev = g.__fleetSync!;
  const presence: Record<string, SyncPresenceRow> = { ...prev.presence };
  const nodeStatus: Record<string, SyncNodeStatus> = {};
  const seen = new Set<string>();
  const online = new Set<string>();

  const serviceOf = (protocol?: string): "ssh" | "zivpn" | "xray" | undefined => {
    const p = String(protocol ?? "").toLowerCase();
    if (!p) return undefined;
    if (p === "ssh") return "ssh";
    if (p === "zivpn") return "zivpn";
    return "xray";
  };

  for (const [nodeId, beat] of Object.entries(source.beats ?? {})) {
    const beatAt = Number(beat?.lastSeenAt ?? 0);
    const fresh = Boolean(beatAt) && now - beatAt <= BEAT_TTL_MS;
    const names = fresh ? beatPresenceRows(beat) : [];

    // A node that skipped one beat is not proof its users left. Within the
    // offline grace window keep the previously known list (from the graced
    // presence rows) so counters/dots do not blink to zero for one tick.
    const gracedUsers = names.length
      ? names.map((n) => n.user).filter(Boolean)
      : Object.values(presence)
          .filter(
            (row) =>
              row.onlineNodeId === nodeId &&
              now - (row.lastSeenAt || 0) <= OFFLINE_GRACE_MS,
          )
          .map((row) => row.user);

    nodeStatus[nodeId] = {
      nodeId,
      online: fresh,
      lastSeenAt: beatAt,
      // A quiet node keeps its last known telemetry elsewhere; its user list is
      // only cleared once the grace window above has also expired.
      onlineUsers: Array.from(new Set(gracedUsers)),
      sessions: new Set(gracedUsers).size,
    };

    for (const r of names) {
      if (!r.user) continue;
      const service = serviceOf(r.protocol);
      const identity = r.accountId || r.user;
      const key = `${nodeId}::${service ?? "any"}::${identity}`;
      const before = presence[key];
      // Several session rows for one account (one per client IP) share this
      // key. Keep every address instead of letting the last row win.
      const sameBeat = seen.has(key);
      seen.add(key);
      online.add(r.user);
      const isNewSession = !before || before.onlineNodeId !== nodeId;
      const connectedAt = r.since
        ? r.since * 1000
        : isNewSession
          ? now
          : (before?.connectedAt ?? now);
      presence[key] = {
        accountId: identity,
        nodeId,
        user: r.user,
        service,
        onlineNodeId: nodeId,
        ip: (sameBeat ? before?.ip : undefined) || r.ip || ipFor(source, identity, nodeId) || before?.ip,
        ips: mergeIps(sameBeat ? before?.ips : undefined, r.ip),
        protocol: r.protocol ?? before?.protocol,
        lastSeenAt: beatAt || now,
        connectedAt: sameBeat && before?.connectedAt ? Math.min(before.connectedAt, connectedAt) : connectedAt,
      };
    }
  }

  // Any (node, user) pair not reported this tick is offline on that node. The
  // row is kept so the UI can still say "offline for 4m 20s" per node.
  for (const [key, row] of Object.entries(presence)) {
    if (now - (row.lastSeenAt || 0) > PRESENCE_TTL_MS) {
      delete presence[key];
      continue;
    }
    // Shared grace: keep the session (and its IPs) until the silence is real.
    if (!seen.has(key) && row.onlineNodeId && now - (row.lastSeenAt || 0) > OFFLINE_GRACE_MS) {
      presence[key] = { ...row, onlineNodeId: null, ip: undefined, ips: undefined };
    }
  }

  // A user inside the grace window is still online for the fleet as a whole.
  for (const row of Object.values(presence)) {
    if (row.onlineNodeId) online.add(row.user);
  }

  return { 
    syncedAt: now, 
    presence, 
    nodeStatus, 
    onlineUsers: Array.from(online).sort(),
    automationJournal: watcherState.automationJournal,
    quotaReport: watcherState.quotaReport,
    xrayUpdate: watcherState.xrayUpdate,
  };
}

/** Last synchronised snapshot. Reads never touch the nodes or the database. */
export function readFleetSync(): FleetSyncSnapshot {
  return g.__fleetSync!;
}

/** Erase every presence row belonging to these usernames.
 *
 *  Presence rows are keyed `${nodeId}::${service}::${username}` and are kept
 *  for a week so the UI can say "offline for 4m". When an account is deleted
 *  and later recreated with the same username, those rows made the fresh
 *  account show the old one's last connected node, last IP and connection
 *  time — on every browser, because the snapshot is server-side. */
export function forgetFleetSyncUsers(names: Iterable<string>): number {
  const drop = new Set(Array.from(names, (n) => String(n ?? "").trim()).filter(Boolean));
  if (!drop.size) return 0;
  const snap = g.__fleetSync!;
  const presence: Record<string, SyncPresenceRow> = {};
  let removed = 0;
  for (const [key, row] of Object.entries(snap.presence)) {
    if (drop.has(String(row?.user ?? ""))) {
      removed += 1;
      continue;
    }
    presence[key] = row;
  }
  if (!removed) return 0;
  const next: FleetSyncSnapshot = {
    ...snap,
    presence,
    onlineUsers: snap.onlineUsers.filter((u) => !drop.has(u)),
  };
  g.__fleetSync = next;
  try {
    kvPut(KV_KEY, next);
  } catch {
    /* memory-only environment */
  }
  return removed;
}

/** Start the 24/7 worker. Idempotent — safe across HMR reloads and repeat
 *  imports; the caller supplies a getter over the heartbeat state so this
 *  module never imports the route (and cannot create a cycle). */
export function startFleetSync(source: () => FleetSyncSource): void {
  if (g.__fleetSyncTimer) return;

  const runWatchers = async () => {
    const now = Date.now();
    try {
      // 1. Automation Journal (always fresh from KV)
      const { readAutomationJournal } = await import("./fleet-automation.server");
      watcherState.automationJournal = readAutomationJournal();

      // 2. Quota Report (every 60s)
      if (now - watcherState.lastQuotaCheck > 60_000) {
        const { quotaReport, internalAgentCall } = await import("./fleet.server");
        watcherState.quotaReport = await quotaReport(internalAgentCall());
        watcherState.lastQuotaCheck = now;
      }

      // 3. Xray Updates (every 6h)
      if (now - watcherState.lastXrayCheck > 6 * 3600_000) {
        const { internalAgentCall, agentFetch } = await import("./fleet.server");
        const call = internalAgentCall();
        const [versions, settings, localProtocols] = await Promise.all([
          agentFetch<{ available: string[]; current: string }>(call, "/xray/versions"),
          agentFetch<{ xrayUpdateAlerts?: boolean }>(call, "/settings"),
          agentFetch<{ updates?: import("./node-feed").ProtocolUpdates }>(call, "/protocol/updates"),
        ]);
        if (versions) {
          const { readNodeRows } = await import("./fleet.server");
          // The NodeRow fields the RPC proxy needs (CapacityNode is structural
          // and deliberately omits the connection secrets).
          type XrayNodeRow = {
            id: string;
            isMaster?: boolean;
            status?: string;
            ip?: string;
            panelDomain?: string;
            vpnDomain?: string;
            agentPort?: number;
            bearerSecret?: string;
          };
          const registry = readNodeRows() as unknown as XrayNodeRow[];
          const master = registry.find((node) => node.isMaster);
          const nodes = registry.filter(
            (n) => !n.isMaster && n.status !== "disabled" && !!n.agentPort,
          );
          const nodeVers: Record<string, string> = {};
          // Best effort check for each node, ALL AT ONCE. FastAPI has no
          // per-node /nodes/:id/xray/version route, so fan out through the
          // TLS-pinned agent RPC proxy the browser uses (/public/node-rpc)
          // with the node's own registration row.
          const { mapNodesParallel } = await import("./node-cache");
          const versionRows = await mapNodesParallel(
            nodes,
            async (node) => {
              const host = node.panelDomain || node.vpnDomain || node.ip || "";
              if (!host) return null;
              const rpc = <T>(method: string, payload: object, timeoutMs: number) =>
                agentFetch<T>(call, "/public/node-rpc", {
                  method: "POST",
                  body: JSON.stringify({
                    nodeId: node.id,
                    host,
                    fallbackHost: node.ip || undefined,
                    ip: node.ip || undefined,
                    port: node.agentPort,
                    bearer: node.bearerSecret || undefined,
                    method, payload, timeoutMs,
                  }),
                });
              const [xray, protocols] = await Promise.all([
                rpc<{ ok?: boolean; node?: { version?: string } }>("xray.version", { withReleases: false }, 8_000),
                rpc<{ ok?: boolean; node?: { updates?: import("./node-feed").ProtocolUpdates } }>("protocol.updates", {}, 26_000),
              ]);
              return { xray, protocols };
            },
            { timeoutMs: 32_000, label: "protocols/versions", fallback: () => null },
          );
          if (master && versions.current) nodeVers[master.id] = versions.current;
          const protocols: Record<string, import("./node-feed").ProtocolUpdates> = {};
          if (master && localProtocols?.updates) protocols[master.id] = localProtocols.updates;
          versionRows.forEach((result, i) => {
            const ver = result?.xray?.node?.version;
            if (result?.xray?.ok && ver) nodeVers[nodes[i].id] = String(ver);
            const updates = result?.protocols?.node?.updates;
            if (result?.protocols?.ok && updates) protocols[nodes[i].id] = updates;
          });
          watcherState.xrayUpdate = { ...versions, nodes: nodeVers, protocols, checkedAt: now, alertsEnabled: settings?.xrayUpdateAlerts !== false };
          watcherState.lastXrayCheck = now;
        }
      }
    } catch (err) {
      console.warn("[fleet-sync] watchers failed:", err);
    }
  };

  // Run watchers initially and then periodically
  void runWatchers();
  const watcherTimer = setInterval(runWatchers, 30_000);
  (watcherTimer as any).unref?.();

  
  // Connect to existing node agent WS endpoints.
  // Worker-only (or single-process ROLE=all): see node-agent-ws.server.ts —
  // these sockets are owned by one process, never by scaled web replicas.
  const beats = source().beats;
  void import("./runtime-flags.server").then(({ isWorker }) => {
    if (!isWorker()) return;
    return import("./node-agent-ws.server").then(({ connectToNodeAgent }) => {
      for (const [nodeId, beat] of Object.entries(beats)) {
        const agentPort = (beat as any).agentPort || 28202;
        const vpnDomain = (beat as any).vpnDomain;
        if (vpnDomain) {
          connectToNodeAgent(nodeId, `http://${vpnDomain}:${agentPort}`);
        }
      }
    });
  });

  const tick = () => {
    try {
      const next = computeFleetSync(source());
      const prevRev = g.__fleetSync?.syncedAt || 0;
      g.__fleetSync = next;
      const at = Date.now();
      
      // If something meaningful changed, broadcast it
      const changed = next.syncedAt !== prevRev;
      // Import the owning module directly. Going through the route module
      // (@/routes/api/public/node-heartbeat) creates an import cycle whose
      // re-exports can still be undefined here - that threw
      // "getFeedSnapshot is not a function" and silently killed the push.
      import("@/lib/heartbeat/feed-snapshot.server")
        .then(({ broadcastWS, publishSharedFeed }) => {
          if (changed) broadcastWS();
          // Owner mirrors the prepared snapshot to Redis so scaled ROLE=web
          // replicas serve real fleet data instead of their own empty Maps.
          // Self-gated (owner + Redis up) and internally rate-limited to ≤1/s;
          // runs every tick — not only on the syncedAt branch — so a pure rev
          // bump (new usage, unchanged presence) is mirrored too. No-op on
          // single-VPS (queue off → this process owns the feed and builds it).
          void publishSharedFeed();
        })
        .catch(() => {});

      if (at - (g.__fleetSyncPersistAt ?? 0) >= PERSIST_MS) {
        g.__fleetSyncPersistAt = at;
        try {
          kvPut(KV_KEY, next);
        } catch {
          /* memory-only environment */
        }
      }
    } catch (err) {
      console.warn("[fleet-sync] tick failed:", err);
    }
  };
  tick();
  const timer = setInterval(tick, SYNC_MS);
  // Never hold the process open just for telemetry.
  (timer as unknown as { unref?: () => void }).unref?.();
  g.__fleetSyncTimer = timer;
}

