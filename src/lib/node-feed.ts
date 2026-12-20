// Single shared listener for the node push feed.
//
// Model: nodes PUSH usage to /api/public/node-heartbeat.
// The panel UI uses a single WebSocket gateway (/api/ws/feed) to receive
// these pushes instantly.
//
// Features:
//   • WebSocket-first: instant updates with no polling slop.
//   • Automatic polling fallback if the socket drops or is blocked.
//   • Shared snapshot: every component reads from one truth.
//   • Background-safe: reopens on focus, silences when hidden.

import { subscribeWSFeed, isWSConnected, onWSStatusChange } from "./ws-feed";


export interface FeedSnapshot {
  rev: number;
  beats: Record<string, any>;
  userTotals: Record<string, Record<string, number>>;
  /** Per-protocol per-user cumulative bytes. Populated only for agents that
   *  send the real split (Task 3). Legacy agents leave this empty and callers
   *  fall back to the account.protocol single-bucket heuristic. */
  userTotalsByProto: Record<string, Record<string, { xray: number; ssh: number; zivpn: number }>>;
  /** username -> minute/hour traffic buckets measured on the nodes. */
  userSeries: Record<string, UserSeriesRaw>;
  /** Usage kept after the node/user that produced it was deleted. */
  archived: ArchivedUsage;
  /** Retired usage attributed to the node that carried it. */
  archivedByNode: Record<string, ArchivedUsage>;
  /** username -> the account's devices counted across the WHOLE fleet. */
  fleetIps: Record<string, FleetIps>;
  /** username -> live IP strike (offending IP + remaining cooldown). */
  ipStrikes: Record<string, IpStrikeBadge>;
  /** Node-pushed events (service down, quota cutoff, cert renewed, …). */
  events: NodeEventRaw[];
  /** nodeId -> hourly per-protocol byte buckets computed on the SERVER from
   *  the agent's cumulative counters. Authoritative history — this is now
   *  what dashboards read; browser-side deltas are only a live-view cache. */
  nodeHourly: Record<string, NodeHourlyBucket[]>;
  /** Hourly buckets belonging to nodes that were deleted (Task 4). Shared
   *  across every admin so the fleet graph is the same regardless of who
   *  clicked delete or which browser they used. */
  retiredNodeHourly: NodeHourlyBucket[];
  /** `${nodeId}::${username}` -> presence row, computed by the panel's
   *  background sync worker (not by this browser). Authoritative. */
  presence: Record<string, SyncPresenceRaw>;
  /** nodeId -> up/down state as observed by the background worker. */
  nodeStatus: Record<string, SyncNodeStatusRaw>;
  /** epoch ms of the panel's last background sync tick. */
  syncedAt: number;
  automationJournal?: any;
  quotaReport?: any;
  xrayUpdate?: any;
  at: number;
}

export interface AutomationEvent {
  id: string;
  at: number;
  user: string;
  label: string;
  detail: string;
  severity: "info" | "warning" | "critical";
  applied: "done" | "not-found" | "failed" | "n/a";
  notified: "sent" | "skipped" | "failed";
}

export interface QuotaRow {
  user: string;
  state: "ok" | "warning" | "exhausted" | "expired";
  ratio: number;
  usedBytes: number;
  quotaBytes: number;
  expiresAt: number | null;
}

export interface XrayUpdateInfo {
  available: string[];
  current: string;
  nodes: Record<string, string>;
  protocols?: Record<string, ProtocolUpdates>;
  alertsEnabled?: boolean;
  checkedAt?: number;
}

export type UpgradableProtocol = "wireguard" | "amneziawg" | "mtproto";
export const protocolUpdateLabels = { wireguard: "WireGuard tools", amneziawg: "AmneziaWG tools", mtproto: "Telegram MTProto proxy" };
export type ProtocolUpdates = Partial<Record<UpgradableProtocol, { current: string; latest: string; available: boolean; detail?: string }>>;

/** Server-synced presence row — mirrors fleet-sync.server.ts. */
export interface SyncPresenceRaw {
  accountId?: string;
  nodeId: string;
  user: string;
  onlineNodeId: string | null;
  ip?: string;
  /** every client IP the node listed for this account on its last beat */
  ips?: string[];
  protocol?: string;
  lastSeenAt: number;
  connectedAt?: number;
}

export interface SyncNodeStatusRaw {
  nodeId: string;
  online: boolean;
  lastSeenAt: number;
  onlineUsers: string[];
  sessions: number;
}


/** One hour of a node's traffic, split per protocol. Times are ISO strings. */
export interface NodeHourlyBucket {
  t: string;
  rxBytes: number; txBytes: number;
  xrayRxBytes: number; xrayTxBytes: number;
  sshRxBytes: number;  sshTxBytes: number;
  zivpnRxBytes: number; zivpnTxBytes: number;
  /** Physical NIC (wire) bytes for this hour, when the node reported them. */
  nicRxBytes?: number; nicTxBytes?: number;
}


/** One node-measured event, as stored by the heartbeat endpoint. */
export interface NodeEventRaw {
  id: string;
  nodeId: string;
  kind: string;
  ts: number;
  user?: string;
  service?: string;
  reason?: string;
}

/** Combined (all-nodes) device registry for one account. */
export interface FleetIps {
  ips: string[];
  byNode: Record<string, number>;
  /** One row per live device: which IP is served by which node(s). */
  devices?: { ip: string; nodes: string[]; at: number; conns?: number; svc?: string[]; up?: number; down?: number; measurementsByNode?: Record<string, { conns: number; up?: number; down?: number }> }[];
}

/** One account's live IP strike, as the badge renders it. */
export interface IpStrikeBadge {
  strikes: number;
  /** the offending addresses that are banned right now */
  offendingIps: string[];
  /** epoch ms the last offending-IP ban lifts */
  bannedUntil: number;
  /** epoch ms the strike cooldown ends */
  cooldownUntil: number;
  /** account-level restriction (only when "IP Strike Account Ban" is ON) */
  accountBanned: boolean;
  limit?: number;
}

/** [downBytes, upBytes] per bucket start (epoch ms). */
export interface UserSeriesRaw {
  m: Record<string, [number, number, number?]>;
  h: Record<string, [number, number, number?]>;
}

export interface ArchivedUsage {
  total: number;
  xray: number;
  ssh: number;
  zivpn: number;
}

const EMPTY_ARCHIVE: ArchivedUsage = { total: 0, xray: 0, ssh: 0, zivpn: 0 };

/** How long one fetched snapshot is reused for.
 *
 *  This used to be 50 ms with a 100 ms poll timer, i.e. ~10 requests/second
 *  PER TAB against a 12 kB endpoint. Once the browser's 6-connection limit is
 *  saturated every request queues behind the storm and shows up as ~1 s in the
 *  network tab even though the server answers in <10 ms — and it gets worse
 *  linearly with node/user count. The WebSocket feed is the realtime path;
 *  polling is only a fallback, so a 1 s reuse window is plenty. */
const FRESH_MS = 1_000;
/** While the tab is hidden we keep serving the last snapshot for this long. */
const HIDDEN_FRESH_MS = 60_000;
/** Poll cadence used ONLY when the WebSocket feed is down. */
const POLL_MS = 2_000;

let snap: FeedSnapshot = {
  rev: 0, beats: {}, userTotals: {}, userTotalsByProto: {},
  userSeries: {}, archived: EMPTY_ARCHIVE, fleetIps: {}, ipStrikes: {},
  archivedByNode: {},
  events: [], nodeHourly: {}, retiredNodeHourly: [],
  presence: {}, nodeStatus: {}, syncedAt: 0, at: 0,
};
let inflight: Promise<FeedSnapshot> | null = null;
const subs = new Set<(s: FeedSnapshot) => void>();

function notifySubs() {
  for (const fn of subs) fn(snap);
}

function hidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/** Hard deadline for one feed poll. `fetch()` has none, so a snapshot request
 *  the backend never answers used to hold its concurrency slot (and poison the
 *  single-flight `inflight` promise every consumer awaits) forever. */
const FEED_TIMEOUT_MS = 15_000;

async function refresh(): Promise<FeedSnapshot> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FEED_TIMEOUT_MS);
  try {
    const q = snap.rev ? `?rev=${snap.rev}` : "";
    const res = await fetch(`/api/public/node-heartbeat${q}`, {
      cache: "no-store",
      credentials: "include",
      signal: ac.signal,
    });

    if (res.ok) {
      const body = (await res.json()) as {
        rev?: number;
        unchanged?: boolean;
        beats?: Record<string, any>;
        userTotals?: Record<string, Record<string, number>>;
        userTotalsByProto?: Record<string, Record<string, { xray: number; ssh: number; zivpn: number }>>;
        userSeries?: Record<string, UserSeriesRaw>;
        archived?: ArchivedUsage;
        archivedByNode?: Record<string, ArchivedUsage>;
        fleetIps?: Record<string, FleetIps>;
        ipStrikes?: Record<string, IpStrikeBadge>;
        events?: NodeEventRaw[];
        nodeHourly?: Record<string, NodeHourlyBucket[]>;
        retiredNodeHourly?: NodeHourlyBucket[];
        presence?: Record<string, SyncPresenceRaw>;
        nodeStatus?: Record<string, SyncNodeStatusRaw>;
        syncedAt?: number;
      };
      // Presence/status ride along even on an "unchanged" answer: the server's
      // background worker keeps ageing them out on its own clock.
      const synced = {
        presence: body.presence ?? snap.presence,
        nodeStatus: body.nodeStatus ?? snap.nodeStatus,
        syncedAt: Number(body.syncedAt ?? snap.syncedAt) || snap.syncedAt,
      };
      if (body.unchanged) {
        // Nothing new was pushed — reuse the snapshot, just mark it fresh.
        snap = { ...snap, ...synced, at: Date.now() };
      } else {
        snap = {
          rev: Number(body.rev ?? 0),
          beats: body.beats ?? {},
          userTotals: body.userTotals ?? {},
          userTotalsByProto: body.userTotalsByProto ?? {},
          userSeries: body.userSeries ?? {},
          archived: body.archived ?? EMPTY_ARCHIVE,
          archivedByNode: body.archivedByNode ?? {},
          fleetIps: body.fleetIps ?? {},
          ipStrikes: body.ipStrikes ?? {},
          events: body.events ?? [],
          nodeHourly: body.nodeHourly ?? {},
          retiredNodeHourly: body.retiredNodeHourly ?? [],
          ...synced,
          at: Date.now(),
        };
      }
      notifySubs();
    }
  } catch {
    /* offline / timed out / preview — keep the last snapshot instead of blanking */
  } finally {
    clearTimeout(timer);
  }
  return snap;

}


let wsUnsub: (() => void) | null = null;

/** True for a whole-fleet frame (both panel back-ends always send these). */
export function isFullSnapshot(data: Partial<FeedSnapshot>): boolean {
  return !!data && typeof data.beats === "object" && data.beats !== null
    && typeof data.userTotals === "object" && data.userTotals !== null;
}

function startWS() {
  if (typeof window === "undefined" || wsUnsub) return;
  wsUnsub = subscribeWSFeed((data: Partial<FeedSnapshot>) => {
    // A full snapshot whose rev is LOWER than ours means the panel restarted
    // and its counter began again from 0. Comparing revs alone discarded every
    // frame from the new process, so the screens froze while the socket still
    // looked healthy. Adopt it wholesale instead of merging into stale data.
    if (data.rev && data.rev < snap.rev && isFullSnapshot(data)) {
      snap = { ...snap, ...data, at: Date.now() } as FeedSnapshot;
      notifySubs();
      return;
    }
    // Partial or full update from WS
    if (data.rev && data.rev >= snap.rev) {
      // Incremental or full update from WS
      snap = { 
        ...snap, 
        ...data, 
        at: Date.now(),
        // Deep merge keys that ride as partials
        presence: data.presence ? { ...snap.presence, ...data.presence } : snap.presence,
        nodeStatus: data.nodeStatus ? { ...snap.nodeStatus, ...data.nodeStatus } : snap.nodeStatus,
        beats: data.beats ? { ...snap.beats, ...data.beats } : snap.beats,
        userSeries: data.userSeries ? { ...snap.userSeries, ...data.userSeries } : snap.userSeries,
        fleetIps: data.fleetIps ? { ...snap.fleetIps, ...data.fleetIps } : snap.fleetIps,
        // Replace wholesale: a cleared strike must disappear, not linger.
        ipStrikes: data.ipStrikes ?? snap.ipStrikes,
        userTotals: data.userTotals ? { ...snap.userTotals, ...data.userTotals } : snap.userTotals,
        userTotalsByProto: data.userTotalsByProto ? { ...snap.userTotalsByProto, ...data.userTotalsByProto } : snap.userTotalsByProto,
        nodeHourly: data.nodeHourly ? { ...snap.nodeHourly, ...data.nodeHourly } : snap.nodeHourly,
        retiredNodeHourly: data.retiredNodeHourly ?? snap.retiredNodeHourly,
        automationJournal: data.automationJournal ? { ...snap.automationJournal, ...data.automationJournal } : snap.automationJournal,
      } as FeedSnapshot;
      notifySubs();
    }
  });

}

/** Shared snapshot of everything the nodes have pushed. Cheap to call often. */
export async function getFeed(): Promise<FeedSnapshot> {
  startWS();
  const ttl = hidden() ? HIDDEN_FRESH_MS : FRESH_MS;
  if (snap.at && Date.now() - snap.at < ttl) return snap;
  if (inflight) return inflight;
  inflight = refresh().finally(() => { inflight = null; });
  return inflight;
}


/** Beats only — the shape every existing caller already expects. */
export async function getBeats<T = any>(): Promise<Record<string, T>> {
  return (await getFeed()).beats as Record<string, T>;
}

/** Per-node beat read.
 *
 *  Hits the constant-size slice endpoint (`?node=<id>`) instead of pulling the
 *  whole fleet snapshot, so a node page stays in the milliseconds however many
 *  nodes exist. Falls back to the full feed on an older panel build that does
 *  not know the `node` parameter. */
const nodeBeatCache = new Map<string, { at: number; value: Record<string, any> }>();
const NODE_BEAT_FRESH_MS = 1_000;

export async function getNodeBeats<T = any>(nodeId: string): Promise<Record<string, T>> {
  const key = String(nodeId ?? "").trim();
  if (!key) return {};
  const hit = nodeBeatCache.get(key);
  if (hit && Date.now() - hit.at < NODE_BEAT_FRESH_MS) return hit.value as Record<string, T>;
  try {
    const res = await fetch(`/api/public/node-heartbeat?node=${encodeURIComponent(key)}`, {
      cache: "no-store",
      credentials: "include",
    });
    if (res.ok) {
      const body = (await res.json()) as { node?: string; beats?: Record<string, any> };
      if (body && body.node === key && body.beats) {
        nodeBeatCache.set(key, { at: Date.now(), value: body.beats });
        return body.beats as Record<string, T>;
      }
    }
  } catch {
    /* fall through to the full feed */
  }
  return getBeats<T>();
}

/** Cumulative per-node/per-user byte ledger the nodes reported. */
export async function getUserTotals(): Promise<Record<string, Record<string, number>>> {
  return (await getFeed()).userTotals;
}

/** Per-user minute/hour traffic buckets the nodes measured. */
export async function getUserSeries(): Promise<Record<string, UserSeriesRaw>> {
  return (await getFeed()).userSeries;
}

/** Events the nodes pushed (alert feed + Telegram forwarding). */
export async function getNodeEvents(): Promise<NodeEventRaw[]> {
  return (await getFeed()).events;
}

/** Usage that outlived the node/user it came from. */
export async function getArchivedUsage(): Promise<ArchivedUsage> {
  return (await getFeed()).archived;
}

/** Retired usage per node — bytes of users deleted since, kept on the node. */
export async function getArchivedUsageByNode(): Promise<Record<string, ArchivedUsage>> {
  return (await getFeed()).archivedByNode;
}

/** Server-computed per-node hourly buckets. Authoritative traffic history. */
export async function getNodeHourly(): Promise<Record<string, NodeHourlyBucket[]>> {
  return (await getFeed()).nodeHourly;
}

/** Retired-node hourly buckets, shared across every admin (Task 4). */
export async function getRetiredNodeHourly(): Promise<NodeHourlyBucket[]> {
  return (await getFeed()).retiredNodeHourly;
}

/** Per-protocol per-user cumulative bytes (Task 3). Empty when every agent
 *  is still on the legacy single-number wire format. */
export async function getUserTotalsByProto(): Promise<
  Record<string, Record<string, { xray: number; ssh: number; zivpn: number }>>
> {
  return (await getFeed()).userTotalsByProto;
}


/** Force the next getFeed() to hit the network — used right after a purge. */
export function invalidateFeed(): void {
  snap = { ...snap, at: 0 };
}

/** Last known snapshot without touching the network. */
export function peekFeed(): FeedSnapshot { return snap; }

// A hidden→visible flip means the operator is looking again: drop the cache so
// the very next getFeed() pulls the live snapshot instead of a stale one.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (!hidden()) snap = { ...snap, at: 0 };
  });
}

/** Panel-synced presence, computed by the background worker (browser-independent). */
export async function getPresenceSync(): Promise<Record<string, SyncPresenceRaw>> {
  return (await getFeed()).presence;
}

/** Panel-synced per-node up/down state. */
export async function getNodeStatusSync(): Promise<Record<string, SyncNodeStatusRaw>> {
  return (await getFeed()).nodeStatus;
}

/** Poll cadence while the WebSocket is up: a cheap "unchanged?" safety net.
 *  An open socket only proves the pipe exists, not that frames are arriving. */
const WS_SAFETY_POLL_MS = 10_000;

// One shared engine for every subscriber. The timer used to belong to the
// first subscriber's closure, so when that screen unmounted while another
// stayed open the poller could be orphaned or never restarted.
let pollTimer: number | null = null;
let pollEvery = 0;
let wsStatusUnsub: (() => void) | null = null;

function armPoll(ms: number) {
  if (typeof window === "undefined") return;
  if (pollTimer != null && pollEvery === ms) return;
  if (pollTimer != null) clearInterval(pollTimer);
  pollEvery = ms;
  pollTimer = window.setInterval(() => {
    if (hidden()) return;          // no traffic while the tab is in the background
    void getFeed();
  }, ms) as unknown as number;
}

function stopPoll() {
  if (pollTimer != null) clearInterval(pollTimer);
  pollTimer = null;
  pollEvery = 0;
}

/** Subscribe to snapshot updates (WS push or poll tick). */
export function subscribeFeed(fn: (s: FeedSnapshot) => void): () => void {
  subs.add(fn);
  // Send the current one immediately if we have it
  if (snap.at) fn(snap);

  // Start the engine if this is the first sub
  void getFeed();

  if (typeof window !== "undefined" && !wsStatusUnsub) {
    armPoll(isWSConnected() ? WS_SAFETY_POLL_MS : POLL_MS);
    wsStatusUnsub = onWSStatusChange((wsUp) => {
      armPoll(wsUp ? WS_SAFETY_POLL_MS : POLL_MS);
    });
  }

  return () => {
    subs.delete(fn);
    if (subs.size === 0) {
      stopPoll();
      wsStatusUnsub?.();
      wsStatusUnsub = null;
    }
  };
}

