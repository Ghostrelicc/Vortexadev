import type { ArchivedUsage, CounterSnap, Entry, NodeEvent, NodeHourlyBucket, NodeUserSet, RawProtoSplit, RetiredSplit, SshRawSplit, UserSeries } from "@/lib/heartbeat/types";
import { EVENTS_CAP } from "@/lib/heartbeat/util.server";
import { persist } from "@/lib/panel-store.server";
import { setNodePin } from "@/routes/api/public/node-handshake";

export const g = globalThis as unknown as {
  __nodeBeats?: Map<string, Entry>;
  /** nodeId -> username -> cumulative bytes reported by that node. */
  __nodeUserTotals?: Map<string, Record<string, number>>;
  /** Same shape as __nodeUserTotals but each value is split per protocol.
   *  Populated when the agent sends userTotalsByProto; falls back to zeroes
   *  for legacy agents so the panel can still tell the two apart. */
  __nodeUserTotalsByProto?: Map<
    string,
    Record<string, { xray: number; ssh: number; zivpn: number }>
  >;
  /** Bumped on every accepted push so listeners can skip unchanged payloads. */
  __nodeBeatRev?: { v: number };
  /** Usage kept after the node/user that produced it was deleted. */
  __nodeArchivedUsage?: ArchivedUsage;
  /** Authoritative per-node user sets for agent-side pull recovery. */
  __nodeUserSets?: Map<string, { rev: string; users: NodeUserSet; at: number }>;
  __nodeUserSetSeq?: { v: number };
  /** username -> time-bucketed traffic history built from pushed deltas. */
  __nodeUserSeries?: Map<string, UserSeries>;
  __nodeUserDaily?: Map<string, Record<string, { down: number; up: number }>>;
  /** username -> ip -> { at, nodes } — fleet-wide device registry. */
  __fleetIps?: Map<
    string,
    Record<
      string,
      {
        at: number;
        nodes: Record<string, number>;
        conns?: Record<string, number>;
        /** Which reporting plane (xray / ssh) last saw this device, and when.
         *  Lets the UI keep an SSH device out of a same-named Xray account. */
        planes?: Record<string, number>;
        bytes?: Record<string, { up?: number; down?: number }>;
      }
    >

  >;
  /** Node-pushed events (service down, quota cutoff, cert renewed, …). */
  __nodeEvents?: NodeEvent[];
  /** nodeId -> last cumulative counters (combined + per-protocol) + timestamp.
   *  This is the SERVER-SIDE ground truth for per-hour delta accounting: we no
   *  longer rely on browser tabs to compute deltas — every push crediting bytes
   *  passes through {@link accrueNodeHourly} here. */
  __nodeLastCounters?: Map<string, CounterSnap>;
  /** nodeId -> hourKey(ISO) -> per-protocol byte bucket, pruned to KEEP_HOURS. */
  __nodeHourly?: Map<string, Record<string, NodeHourlyBucket>>;
  /** hourKey(ISO) -> summed retired bucket across every deleted node. Read by
   *  the shared retired-history feed so ALL admins see the same graph after a
   *  delete, not just the browser that clicked delete. */
  __retiredHourly?: Map<string, NodeHourlyBucket>;
  /** Marker so hydration runs exactly once per process, not per HMR reload. */
  __panelStoreHydrated?: boolean;
};
if (!g.__nodeBeats) g.__nodeBeats = new Map();
if (!g.__nodeUserTotals) g.__nodeUserTotals = new Map();
if (!g.__nodeUserTotalsByProto) g.__nodeUserTotalsByProto = new Map();
if (!g.__nodeBeatRev) g.__nodeBeatRev = { v: 0 };
if (!g.__nodeArchivedUsage) g.__nodeArchivedUsage = { total: 0, xray: 0, ssh: 0, zivpn: 0 };
if (!g.__nodeUserSets) g.__nodeUserSets = new Map();
if (!g.__nodeUserSetSeq) g.__nodeUserSetSeq = { v: 0 };
if (!g.__nodeUserSeries) g.__nodeUserSeries = new Map();
if (!g.__nodeUserDaily) g.__nodeUserDaily = new Map();
if (!g.__fleetIps) g.__fleetIps = new Map();
if (!g.__nodeEvents) g.__nodeEvents = [];
if (!g.__nodeLastCounters) g.__nodeLastCounters = new Map();
if (!g.__nodeHourly) g.__nodeHourly = new Map();
if (!g.__retiredHourly) g.__retiredHourly = new Map();
export const beats = g.__nodeBeats;
export const userTotals = g.__nodeUserTotals;
export const userTotalsByProto = g.__nodeUserTotalsByProto;
export const rev = g.__nodeBeatRev;
export const archived = g.__nodeArchivedUsage;
export const userSets = g.__nodeUserSets;
export const userSetSeq = g.__nodeUserSetSeq;
export const userSeries = g.__nodeUserSeries;
export const userDaily = g.__nodeUserDaily;
export const nodeEvents = g.__nodeEvents;
export const nodeLastCounters = g.__nodeLastCounters;
export const nodeHourly = g.__nodeHourly;
export const retiredHourly = g.__retiredHourly;

export const sshRawSeen: Map<string, Record<string, SshRawSplit>> =
  ((g as Record<string, unknown>).__nodeSshRaw as Map<string, Record<string, SshRawSplit>>) ??
  (((g as Record<string, unknown>).__nodeSshRaw = new Map()) as Map<string, Record<string, SshRawSplit>>);

export const retiredRawSeen: Map<string, Record<string, RawProtoSplit>> =
  ((g as Record<string, unknown>).__nodeRetiredRaw as Map<string, Record<string, RawProtoSplit>>) ??
  (((g as Record<string, unknown>).__nodeRetiredRaw = new Map()) as Map<
    string,
    Record<string, RawProtoSplit>
  >);

export const archivedByNode: Map<string, RetiredSplit> =
  ((g as Record<string, unknown>).__nodeArchivedByNode as Map<string, RetiredSplit>) ??
  (((g as Record<string, unknown>).__nodeArchivedByNode = new Map()) as Map<string, RetiredSplit>);

export const fleetIps = g.__fleetIps;

// One-time hydration from the durable side-loop. Preview / any env without a
// disk driver installed silently no-ops here; a self-hosted VPS with
// PANEL_DB_PATH + better-sqlite3 reloads what the last process saved.
if (!g.__panelStoreHydrated) {
  g.__panelStoreHydrated = true;
  persist.hydrate({
    beat: (nodeId, entry) => beats.set(nodeId, entry as Entry),
    userTotals: (nodeId, ledger) => userTotals.set(nodeId, ledger),
    userTotalsByProto: (nodeId, ledger) => userTotalsByProto.set(nodeId, ledger),
    archived: (a) => {
      archived.total = a.total;
      archived.xray = a.xray;
      archived.ssh = a.ssh;
      archived.zivpn = a.zivpn;
    },
    pin: (nodeId, entry) => setNodePin(nodeId, entry.fingerprint, entry.agentPort, entry.version, (entry as { nodeUuid?: string }).nodeUuid, true),
    userSet: (nodeId, entry) => userSets.set(nodeId, entry),
    userSeries: (user, s) => userSeries.set(user, s),
    nodeHourly: (nodeId, key, bucket) => {
      const rows = nodeHourly.get(nodeId) ?? {};
      rows[key] = bucket;
      nodeHourly.set(nodeId, rows);
    },
    lastCounters: (nodeId, snap) => nodeLastCounters.set(nodeId, snap),
    retiredHourly: (row) => retiredHourly.set(row.t, row),
    fleetIp: (user, ip, row) => {
      const t = (g.__fleetIps ?? new Map()).get(user) ?? {};
      t[ip] = row;
      (g.__fleetIps ?? new Map()).set(user, t);
    },
    event: (e) => {
      nodeEvents.push(e);
      if (nodeEvents.length > EVENTS_CAP) nodeEvents.splice(0, nodeEvents.length - EVENTS_CAP);
    },
    masterBaseline: () => {
      /* stored via master-baseline route module */
    },
    userDaily: (user, day, row) => {
      const days = userDaily.get(user) ?? {};
      days[day] = row;
      userDaily.set(user, days);
    },
  });
}
