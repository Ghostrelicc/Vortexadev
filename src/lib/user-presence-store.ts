// Rolling "last seen" ledger for accounts.
//
// The panel only reports who is connected *right now*. To answer "which node
// was this user last on?" and "how long have they been offline?" we sample the
// live-connection feed and persist the last observation per username.

import { useEffect, useState } from "react";
import { api } from "./api";
import { listNodes, nodeServesProtocol, type NodeProtocol } from "./nodes-store";
import { getScope, homeNodesFor } from "./account-node-scope-store";
import { getBeats, getFeed, type FleetIps } from "@/lib/node-feed";
import { withMasterBeat } from "@/lib/master-beat";
import { startPoll } from "@/lib/poll";
import { CONNECTION_TTL_MS, PRESENCE_GRACE_MS } from "@/lib/connection-freshness";
import { sshLoginNames, sshLoginStem } from "@/lib/ssh-login";

// v2 = per-(node, user) keying. v1 was keyed by username only, which meant a
// user connected through two nodes at once had one node's row silently
// overwrite the other's (whichever came last in object key order).
const KEY = "gr.user.presence.v2";
/** A user flips to "offline" after this much silence — the SAME window the
 *  server snapshot uses. Every surface (accounts list card, account detail
 *  header, live speed) reads this presence map, so they all switch together.
 *  A shorter browser window than the server's made connected accounts flap. */
export const OFFLINE_GRACE_MS = PRESENCE_GRACE_MS;
/** A newly observed session must survive this long before it is shown online. */
export const ONLINE_CONFIRM_MS = 4_000;

const POLL_MS = 3_000; // 3s keeps the UI responsive between heartbeats

/** How long an ENDED session is remembered so "last connected node" keeps
 *  showing where the account was, and when. 30 days. */
export const RETAIN_MS = 30 * 24 * 60 * 60 * 1000;


export interface PresenceRow {
  /** stable account UUID used for all joins and cache keys */
  accountId?: string;
  /** node this row belongs to */
  nodeId: string;
  /** username this row belongs to */
  user: string;
  /** node the user is on *right now* (null when this row's session ended) */
  onlineNodeId: string | null;
  ip?: string;
  protocol?: string;
  /** epoch ms of the most recent observed session */
  lastSeenAt: number;
  /** epoch ms the current/last session started */
  connectedAt?: number;
  /** first observation of a candidate live session; prevents one-poll green dots */
  onlineObservedAt?: number;
  /** browser clock of the last poll that saw this row as a live candidate */
  candidateAt?: number;
  /** every client IP the node listed for this session on its last beat */
  ips?: string[];
  /** true when this row was derived from admin scope instead of measured by
   *  a node heartbeat — UI must label it "estimated", never as live data. */
  estimated?: boolean;
}

/** `${nodeId}::${service}::${username}`. v2 without service is migrated as `any`. */
export type PresenceKey = string;
export type PresenceMap = Record<PresenceKey, PresenceRow>;

const presenceIndexes = new WeakMap<PresenceMap, Map<string, PresenceRow[]>>();

function presenceIndex(map: PresenceMap) {
  const cached = presenceIndexes.get(map);
  if (cached) return cached;
  const index = new Map<string, PresenceRow[]>();
  for (const row of Object.values(map)) {
    const key = String(row.accountId || row.user || "").toLowerCase();
    const bucket = index.get(key);
    if (bucket) bucket.push(row);
    else index.set(key, [row]);
  }
  presenceIndexes.set(map, index);
  return index;
}

/** Decide whether a row the source reports as live is shown online yet.
 *
 *  - A row that is ALREADY online on this node stays online — confirmation only
 *    gates brand-new sessions. Re-confirming a live row whenever the node's own
 *    beat timestamp aged a little is what made connected accounts loop
 *    offline → online every few seconds.
 *  - A candidate keeps its first-observation clock across consecutive polls.
 *    Continuity is measured on the browser's poll clock (`candidateAt`), never
 *    on the node's beat time, which only moves when a fresh beat lands. */
export function presenceConfirmation(prev: PresenceRow | undefined, nodeId: string, now: number) {
  if (prev?.nodeId === nodeId && prev.onlineNodeId === nodeId) {
    return { observedAt: prev.onlineObservedAt ?? now, confirmed: true };
  }
  const lastCandidate = Number(prev?.candidateAt ?? prev?.lastSeenAt ?? 0);
  const continuous =
    prev?.nodeId === nodeId && !!prev.onlineObservedAt && now - lastCandidate <= OFFLINE_GRACE_MS;
  const observedAt = continuous ? (prev!.onlineObservedAt ?? now) : now;
  return { observedAt, confirmed: now - observedAt >= ONLINE_CONFIRM_MS };
}

export function presenceKey(
  nodeId: string,
  accountId: string,
  service?: NodeProtocol | null,
): PresenceKey {
  return `${nodeId}::${service ?? "any"}::${accountId}`;
}

function load(): PresenceMap {
  if (typeof window === "undefined") return {};
  let raw: PresenceMap = {};
  try {
    const stored = localStorage.getItem(KEY);
    if (stored) raw = JSON.parse(stored) as PresenceMap;
  } catch {
    return {};
  }
  // A cached "online" flag is only trusted while it is still inside the live
  // window (OFFLINE_GRACE_MS). That keeps a user who really is connected green
  // the moment their tab opens - no offline->online flip a few seconds later -
  // while anything older is shown as offline until the background sync says
  // otherwise.
  const out: PresenceMap = {};
  const now = Date.now();
  for (const [k, row] of Object.entries(raw)) {
    if (!row?.user || !row?.nodeId) continue;
    // Keep the HISTORY. "Last connected node" must survive a disconnect —
    // dropping rows after 60 s is why the card fell back to "No sessions yet"
    // moments after the user hung up. Rows are only marked offline here; they
    // are retained for RETAIN_MS so the panel can still answer "where was this
    // account last seen, and how long ago".
    if (now - (row.lastSeenAt || 0) > RETAIN_MS) continue;

    const stillLive = !!row.onlineNodeId && now - (row.lastSeenAt || 0) <= OFFLINE_GRACE_MS;
    out[k] = stillLive ? { ...row } : { ...row, onlineNodeId: null, ip: undefined };
  }
  return out;
}
function save(v: PresenceMap) {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* quota */
  }
}

let cache: PresenceMap = load();
let started = false;
const subs = new Set<(v: PresenceMap) => void>();

/** Which node a connection is credited to — same rule the node pages use. */
function homeNode(accountKey: string, svc: NodeProtocol): string | null {
  const nodes = listNodes();
  if (!nodes.length) return null;
  const masterId = nodes.find((n) => n.isMaster)?.id ?? nodes[0].id;
  const ids = new Set(nodes.map((n) => n.id));
  const homes = homeNodesFor(accountKey, ids, masterId);
  // Orphan (explicitly restricted, all scoped nodes deleted): no valid home;
  // do NOT silently credit the session to master.
  if (homes.length === 0) return null;
  // Legacy scope rows with no assignment have no home and were returned above.
  const s = getScope(accountKey);
  if (!s.restricted) return null;
  const filtered = homes.filter((n: string) => nodeServesProtocol(n, svc));
  return filtered[0] ?? null;
}

export interface RawBeat {
  lastSeenAt?: number;
  sessions?: Array<{ accountId?: string; user?: string; ip?: string; protocol?: string; since?: number }>;
  onlineUsers?: string[];
}

/** Beats older than this are stale — the node stopped talking, so anyone it
 *  last reported is treated as disconnected instead of frozen "online".
 *  Matches the server worker (12 s) so one late beat cannot flap the dot. */
const BEAT_TTL_MS = CONNECTION_TTL_MS;

/** Everyone a node beat says is connected right now.
 *
 *  Uses the detailed `sessions` rows AND the `onlineUsers` list together.
 *  Before, any session row (for example one SSH user) made the store ignore
 *  `onlineUsers` completely, so every Xray user that the access log had not
 *  caught stayed "Offline" while they were clearly moving traffic. */
export function beatSessionRows(beat: RawBeat | undefined): Array<{
  user: string; accountId: string; ip?: string; protocol?: string; since: number;
}> {
  const rows = Array.isArray(beat?.sessions) ? beat!.sessions! : [];
  const out = rows.map((r) => ({
    user: String(r.user ?? ""),
    accountId: String(r.accountId ?? r.user ?? ""),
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
    out.push({ user: u, accountId: u, ip: undefined, protocol: undefined, since: 0 });
  }
  return out;
}

async function pull() {
  const now = Date.now();
  const next: PresenceMap = { ...cache };

  // ── push path (authoritative): nodes report their own connected clients on
  // every heartbeat, and the panel's BACKGROUND SYNC WORKER folds those beats
  // into a presence snapshot on its own timer — 24/7, whether or not an admin
  // has a tab open. This browser just mirrors that snapshot; it no longer
  // decides who is online.
  // The master/panel node runs in-process and never posts a real heartbeat —
  // fold in its synthesized beat (same as the fleet dashboard does) so users
  // connected via "Local" are visible here too.
  const feed = await getFeed().catch(() => null);
  const serverPresence = feed?.presence ?? {};
  const serverSynced = Number(feed?.syncedAt ?? 0) > 0;
  const serverNodes = new Set(Object.keys(feed?.nodeStatus ?? {}));
  const rawBeats: Record<string, RawBeat> = await getBeats<RawBeat>();
  const beats: Record<string, RawBeat> = await withMasterBeat(rawBeats);
  // Fleet device registry — every node reports the client IPs it serves per
  // user. It's the fallback source of an IP when an agent's session rows have
  // no `ip` field, so a user is never shown online with a blank address.
  const fleetIps: Record<string, FleetIps> = feed?.fleetIps ?? {};
  const ipFor = (user: string, nodeId: string): string | undefined => {
    const row = fleetIps[user];
    if (!row) return undefined;
    const onNode = (row.devices ?? []).filter((d) => d.nodes?.includes(nodeId));
    const pick = (onNode.length ? onNode : (row.devices ?? []))
      .slice()
      .sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    return pick?.ip || row.ips?.[0];
  };

  // Keys (`node::user`) confirmed live this round, plus the set of usernames
  // measured by *any* node — the latter gates the scope-based fallback below.
  const seenKeys = new Set<string>();
  const measuredUsers = new Set<string>();
  // Keys written by a local beat this round (several session rows, one per IP).
  const seenRound = new Set<string>();

  // 1. Adopt the server-synced rows. They carry session continuity and offline
  //    transitions computed on the panel's clock — but a snapshot served by a
  //    different worker instance can lag by a tick and report a still-connected
  //    user as offline. Only accept "offline" once our own last observation is
  //    older than the grace window; otherwise keep the live row.
  for (const [key, row] of Object.entries(serverPresence)) {
    if (!row?.user || !row?.nodeId) continue;
    const prev = next[key];
    const serverOnline = row.onlineNodeId ?? null;
    const holdOnline =
      !serverOnline &&
      !!prev?.onlineNodeId &&
      now - Number(prev.lastSeenAt || 0) <= OFFLINE_GRACE_MS;
    next[key] = {
      accountId: row.accountId,
      nodeId: row.nodeId,
      user: row.user,
      onlineNodeId: holdOnline ? (prev?.onlineNodeId ?? null) : serverOnline,
      ip: holdOnline ? prev?.ip : row.ip,
      ips: holdOnline ? prev?.ips : row.ips,
      protocol: row.protocol ?? prev?.protocol,
      lastSeenAt: Math.max(Number(row.lastSeenAt ?? 0), holdOnline ? Number(prev?.lastSeenAt || 0) : 0),
      connectedAt: row.connectedAt ?? prev?.connectedAt,
      onlineObservedAt: prev?.onlineObservedAt,
      candidateAt: prev?.candidateAt,
      estimated: false,
    };
    // The server snapshot is authoritative for every account it knows about —
    // including the ones it currently reports OFFLINE. Restricting this mark
    // to online rows let the `/connections` fallback below resurrect a
    // disconnected account from a stale session row, which is why an account
    // flipped back to green seconds after it was shown offline.
    measuredUsers.add(row.user);
    if (row.accountId) measuredUsers.add(String(row.accountId));
    if (next[key].onlineNodeId) {
      if (holdOnline) {
        seenKeys.add(key);
        continue;
      }
      const { observedAt, confirmed } = presenceConfirmation(prev, row.nodeId, now);
      next[key].onlineObservedAt = observedAt;
      next[key].candidateAt = now;
      if (!confirmed) {
        next[key].onlineNodeId = null;
      } else {
        seenKeys.add(key);
      }
    } else {
      next[key].onlineObservedAt = undefined;
      next[key].candidateAt = undefined;
      next[key].ips = undefined;
    }
  }

  // 2. Local/master beat only. Remote nodes are covered by the worker above;
  //    re-deriving them here would just race the authoritative snapshot.
  for (const [nodeId, beat] of Object.entries(beats)) {
    if (serverSynced && serverNodes.has(nodeId)) continue;
    const beatAt = Number(beat?.lastSeenAt ?? 0);
    if (!beatAt || now - beatAt > BEAT_TTL_MS) continue; // node itself went quiet

    const names = beatSessionRows(beat);
    for (const r of names) {
      if (!r.user) continue;
      // The client address is nice-to-have, NOT proof of a session. Xray's
      // byte-counter feed reports "this user moved traffic in the last window"
      // without an address (the access log may be off, or the node may run
      // without session detail). Requiring an IP here left those users stuck
      // on the red dot forever even while they were clearly connected, so an
      // unknown address now renders as "—" instead of hiding the session.
      const resolvedIp = r.ip || ipFor(r.accountId, nodeId) || ipFor(r.user, nodeId);
      const key = presenceKey(nodeId, r.accountId, rowGroup(r.protocol));
      const prev = next[key];
      const { observedAt, confirmed } = presenceConfirmation(prev, nodeId, now);
      measuredUsers.add(r.user);
      measuredUsers.add(r.accountId);
      if (confirmed) seenKeys.add(key);
      const sameRound = seenRound.has(key);
      seenRound.add(key);

      // Session continuity (Task 5). Prefer the authoritative per-session
      // start time when the agent provided one (`since`).
      //
      // Without `since`, "same node as before ⇒ same session" is too weak:
      // a user can legitimately disconnect and reconnect to the same node
      // between two polls (mobile flapping, app backgrounding, brief network
      // blip). That would silently backdate the new session's duration.
      //
      // Rule: only carry forward the previous connectedAt when this same
      // (node, user) row was ALREADY online in the previous poll.
      const isNewSession = !prev || (prev.onlineNodeId !== nodeId && !prev.onlineObservedAt);
      const startedAt = r.since ? r.since * 1000 : isNewSession ? now : (prev?.connectedAt ?? now);
      next[key] = {
        accountId: r.accountId,
        nodeId,
        user: r.user,
        onlineNodeId: confirmed ? nodeId : null,
        onlineObservedAt: observedAt,
        candidateAt: now,
        ip: (sameRound ? prev?.ip : undefined) || resolvedIp || prev?.ip,
        ips: [...new Set([...(sameRound ? (prev?.ips ?? []) : []), ...(r.ip ? [r.ip] : [])])],
        protocol: r.protocol ?? prev?.protocol,
        lastSeenAt: beatAt,
        connectedAt: startedAt,
        estimated: false,
      };
    }
  }

  // ── fallback: accounts terminating on the panel VPS itself, or very old
  // agents that never push session detail. Attribution here comes from the
  // admin's configured scope, NOT from measured traffic, so rows are flagged
  // `estimated` and the UI must label them as such. Skipped entirely for any
  // user a node already measured this round.
  try {
    const live = await api.connections.list();
    for (const c of live) {
      const name = String(c.username);
      if (measuredUsers.has(name) || (c.accountId && measuredUsers.has(String(c.accountId)))) continue;
      // Evidence clock for this fallback row. `connectedAt` is when the
      // session STARTED (could be hours ago), so it can never prove the client
      // is still there. The API now reports when the session was last observed
      // (`at` epoch ms / `lastSeenAt` ISO); ignore rows that are already past
      // the same grace window the presence map uses.
      const evidenceAt =
        Number(c.at ?? 0) ||
        (c.lastSeenAt ? new Date(c.lastSeenAt).getTime() : 0);
      if (Number.isFinite(evidenceAt) && evidenceAt > 0 && now - evidenceAt > OFFLINE_GRACE_MS) continue;
      const svc: NodeProtocol =
        c.protocol === "ssh" ? "ssh" : c.protocol === "zivpn" ? "zivpn" : "xray";
      const node = homeNode(String(c.accountId ?? c.username), svc);
      if (!node) continue;
      // The server snapshot already tracks this node; it decided this account
      // is not online there, so an estimate must not overrule it.
      if (serverSynced && serverNodes.has(node)) continue;
      const accountId = String(c.accountId ?? c.username);
      const key = presenceKey(node, accountId, svc);
      const prev = next[key];
      const { observedAt, confirmed } = presenceConfirmation(prev, node, now);
      if (confirmed) seenKeys.add(key);
      // Keep the session clock running. The panel API often returns these
      // fallback rows without a `connectedAt`, so stamping `now` on every poll
      // made "connected for" restart at 0s every few seconds. As long as the
      // same (node, user) was already online in the previous round, the
      // session is the same session — carry its original start forward.
      const reported = c.connectedAt ? new Date(c.connectedAt).getTime() : NaN;
      const carried = prev?.onlineNodeId === node ? Number(prev?.connectedAt ?? 0) : 0;
      const startedAt =
        Number.isFinite(reported) && reported > 0 ? reported : carried > 0 ? carried : now;
      next[key] = {
        accountId,
        nodeId: node,
        user: name,
        onlineNodeId: confirmed ? node : null,
        onlineObservedAt: observedAt,
        candidateAt: now,
        // Panel/master-terminated sessions often come back without an `ip`;
        // reuse the same fleet-registry fallback chain as node-reported rows.
        ip: c.ip || ipFor(name, node) || prev?.ip,
        protocol: c.protocol,
        // Stamp the EVIDENCE time, not the poll time: with `now` every poll
        // that still saw an ageing session row extended its online grace.
        lastSeenAt: evidenceAt > 0 ? evidenceAt : now,
        connectedAt: startedAt,
        estimated: true,
      };
    }
  } catch {
    /* panel API unreachable — beats still count */
  }

  // Any (node, user) pair not reported this round is offline on that node;
  // keep the row so the UI can show "offline for 4m 20s" per node.
  for (const [key, row] of Object.entries(next)) {
    // Drop the live IP too: a disconnected client must not keep showing an
    // address on the node it just left.
    // …but only once the silence has lasted the 15 s grace period.
    if (!seenKeys.has(key) && row.onlineNodeId && now - (row.lastSeenAt || 0) > OFFLINE_GRACE_MS) {
      next[key] = { ...row, onlineNodeId: null, ip: undefined, ips: undefined, onlineObservedAt: undefined, candidateAt: undefined };
    }
    // Only genuinely ancient history is forgotten (see RETAIN_MS) — an ended
    // session must never vanish just because the tunnel dropped.
    if (now - (row.lastSeenAt || 0) > RETAIN_MS) delete next[key];
  }


  cache = next;
  save(cache);
  for (const fn of subs) fn(cache);
}

/** Service group a presence row belongs to. Two accounts may legitimately share
 *  a username (one SSH, one Xray); without this filter the SSH session showed
 *  the Xray account as online and lent it the other one's IP. */
export function rowGroup(protocol?: string): NodeProtocol | null {
  const p = String(protocol ?? "").toLowerCase();
  if (!p) return null; // unknown — never exclude, older agents omit it
  if (p === "ssh") return "ssh";
  if (p === "zivpn") return "zivpn";
  return "xray";
}

/** Every row (one per node) recorded for a username — online first, newest first.
 *  Pass `service` to keep only rows measured for that protocol group, and
 *  `accountIds` (panel id / account UUID) so two accounts that merely SHARE a
 *  username — e.g. `ibrahim` on VLESS and `ibrahim` on SSH — can never inherit
 *  each other's live session. */
export function sessionsForUser(
  map: PresenceMap,
  username?: string,
  loginUsername?: string,
  service?: NodeProtocol,
  accountIds?: Array<string | undefined>,
): PresenceRow[] {
  const names = new Set<string>();
  const add = (value: unknown) => {
    const text = String(value ?? "").trim();
    if (text) names.add(text.toLowerCase());
  };
  for (const value of [username, loginUsername]) {
    add(value);
    if (service === "ssh" && String(value ?? "").trim()) {
      for (const alias of sshLoginNames(String(value))) add(alias);
      const stem = sshLoginStem(String(value));
      if (stem && stem.length <= 32) add(stem);
    }
  }
  const ids = new Set(
    (accountIds ?? []).filter(Boolean).map((value) => String(value).toLowerCase()),
  );
  if (service === "ssh") {
    for (const id of ids) {
      add(id);
      for (const alias of sshLoginNames(id, id)) add(alias);
    }
  }
  if (!names.size && !ids.size) return [];

  const index = presenceIndex(map);
  const candidates: PresenceRow[] = [];
  for (const key of new Set([...ids, ...names])) {
    for (const row of index.get(key) ?? []) {
      const user = String(row.user ?? "").toLowerCase();
      const id = String(row.accountId ?? "").toLowerCase();
      if ((id && ids.has(id)) || ((!id || id === user) && names.has(user))) candidates.push(row);
    }
  }

  if (!service) return sortRows(candidates);

  // Protocol scoping. Rows tagged with a protocol must match exactly. Rows
  // from older agents carry no tag: they are only trusted when nothing tagged
  // exists for that (node, user) pair — otherwise a live VLESS session keeps
  // lighting up the SSH account's dot.
  const tagged = candidates.filter((r) => rowGroup(r.protocol) !== null);
  const mine = tagged.filter((r) => rowGroup(r.protocol) === service);
  const taggedPairs = new Set(
    tagged.map((r) => `${r.nodeId}::${String(r.user ?? "").toLowerCase()}`),
  );
  const untrusted = candidates.filter(
    (r) =>
      rowGroup(r.protocol) === null &&
      !taggedPairs.has(`${r.nodeId}::${String(r.user ?? "").toLowerCase()}`),
  );
  return sortRows([...mine, ...untrusted]);
}

function sortRows(rows: PresenceRow[]): PresenceRow[] {
  return rows.sort(
    (a, b) =>
      Number(!!b.onlineNodeId) - Number(!!a.onlineNodeId) ||
      (b.lastSeenAt || 0) - (a.lastSeenAt || 0),
  );
}

/** Rows where the user is connected *right now* — one per node. */
export function onlineSessionsForUser(
  map: PresenceMap,
  username?: string,
  loginUsername?: string,
  service?: NodeProtocol,
  accountIds?: Array<string | undefined>,
): PresenceRow[] {
  return sessionsForUser(map, username, loginUsername, service, accountIds).filter(
    (r) => r.onlineNodeId,
  );
}

/** True when at least one node reports this user connected right now. */
export function isOnline(
  map: PresenceMap,
  username?: string,
  loginUsername?: string,
  service?: NodeProtocol,
  accountIds?: Array<string | undefined>,
): boolean {
  return onlineSessionsForUser(map, username, loginUsername, service, accountIds).length > 0;
}

/** Every identifier an account may be keyed by in a node heartbeat. */
export function accountIdsOf(a: {
  id?: string | number;
  uuid?: string | null;
  accountUuid?: string | null;
}): string[] {
  return [a?.id, a?.uuid, a?.accountUuid].filter(Boolean).map(String);
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  startPoll(pull, POLL_MS, { pushKinds: ["node.status", "user.usage"] });
}

/** Start the presence poller app-wide, without rendering anything.
 *  Mounted by the app shell so the map is already warm when the operator
 *  opens an account — no "offline for 3 seconds, then flips" any more. */
export function startPresenceSync(): void {
  start();
}


export function usePresence(): PresenceMap {
  const [value, setValue] = useState<PresenceMap>(cache);
  useEffect(() => {
    start();
    subs.add(setValue);
    setValue(cache);
    const t = window.setInterval(() => setValue({ ...cache }), 1000);
    return () => {
      subs.delete(setValue);
      window.clearInterval(t);
    };
  }, []);
  return value;
}

/** Single "best" row for a user: a live one if any, else the most recent.
 *  Prefer `sessionsForUser` on surfaces that can show every node. */
export function presenceOf(
  map: PresenceMap,
  username?: string,
  loginUsername?: string,
  service?: NodeProtocol,
  accountIds?: Array<string | undefined>,
): PresenceRow | null {
  return sessionsForUser(map, username, loginUsername, service, accountIds)[0] ?? null;
}

/** "12s ago" / "4m 20s ago" / "3h 12m ago" / "2d 4h ago" */
export function fmtAgo(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m ago`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h ago`;
}

/** Uptime style duration for an active session: "3m 12s", "2h 04m". */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}
