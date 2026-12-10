import {
  forgetSharedFleetIp,
  mergeSharedFleetIps,
  readSharedFleetIps,
  sharedFleetIpsEnabled,
  type FleetIpTable,
} from "@/lib/heartbeat/fleet-ips-shared.server";
import { fleetIps, userSets, userTotals } from "@/lib/heartbeat/state.server";
import type { NodeSession } from "@/lib/heartbeat/types";
import { num } from "@/lib/heartbeat/util.server";
import { bansForNode, evaluateIpViolations, readIpStrikes } from "@/lib/ip-strike.server";
import type { IpCap } from "@/lib/ip-strike.server";
import { ipStrikePolicy } from "@/lib/ip-strike-policy.server";

import { persist } from "@/lib/panel-store.server";
import { CONNECTION_TTL_MS } from "@/lib/connection-freshness";

// ── Fleet-wide IP limit ──────────────────────────────────────────────────
// The IP limit is a property of the ACCOUNT, not of a node: 50 devices on
// node A + 10 on node B against a cap of 60 is exactly at the limit, 61 is
// over it. Each node reports the client IPs it currently serves per user;
// the panel merges them into one registry, keeps the N most recently seen
// IPs and hands every node back the surplus IPs it must drop.
//
// Addendum item A: that registry is no longer necessarily process state. When
// Redis is configured, every merge goes through the atomic Lua script in
// fleet-ips-shared.server.ts and the local map below becomes a MIRROR of the
// shared view — which is what lets heartbeats be load-balanced across N
// replicas while still enforcing one fleet-wide cap per account. With no
// Redis, the map is authoritative and behaviour is byte-identical to before.

/** Safety net only: how long a SILENT node's attribution survives. Normal
 *  disconnects are cleared subtractively on the very next heartbeat, and a
 *  user who stops connecting goes offline within ~10-15s. */
export const IP_WINDOW_MS = CONNECTION_TTL_MS;
/** GC cadence — decoupled from the staleness window so cleanup isn't blocked
 *  behind a full window (which previously let entries live ~2x the window).
 *  Sound logic, kept verbatim; it now runs against shared state too. */
export const IP_SWEEP_MS = 3_000;

export let lastFleetIpSweep = 0;
let lastSharedPull = 0;
let sharedPullInFlight = false;

// ── Debounced, batched durability for the IP registry ────────────────────
// `fleetIps` (in memory / Redis) is the source of truth; sqlite is only a
// crash-restore mirror, so it does NOT need heartbeat-granularity writes.
// Rows are marked dirty here and flushed as ONE batched statement on a short
// timer, instead of one synchronous native write per (user, ip) per beat.
const FLEET_IP_FLUSH_MS = 1_500;
const pendingIpWrites = new Map<string, Set<string>>();
const pendingIpDeletes = new Map<string, Set<string>>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function markIpDirty(user: string, ip: string): void {
  pendingIpDeletes.get(user)?.delete(ip);
  let s = pendingIpWrites.get(user);
  if (!s) pendingIpWrites.set(user, (s = new Set()));
  s.add(ip);
  scheduleFleetIpFlush();
}

function markIpDeleted(user: string, ip: string): void {
  pendingIpWrites.get(user)?.delete(ip);
  let s = pendingIpDeletes.get(user);
  if (!s) pendingIpDeletes.set(user, (s = new Set()));
  s.add(ip);
  scheduleFleetIpFlush();
}

function scheduleFleetIpFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(flushFleetIpWrites, FLEET_IP_FLUSH_MS);
  flushTimer.unref?.();
}

/** Apply every buffered IP-registry change to the durable store. Safe to call
 *  at any time (shutdown, checkpoint, tests). */
export function flushFleetIpWrites(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  for (const [user, ips] of pendingIpDeletes) {
    for (const ip of ips) persist.deleteFleetIp(user, ip);
  }
  pendingIpDeletes.clear();

  const rows: Array<{ user: string; ip: string; row: FleetIpRowLike }> = [];
  for (const [user, ips] of pendingIpWrites) {
    const table = fleetIps.get(user);
    for (const ip of ips) {
      const row = table?.[ip];
      if (row) rows.push({ user, ip, row });
    }
  }
  pendingIpWrites.clear();
  if (rows.length) persist.saveFleetIps(rows as never);
}

type FleetIpRowLike = { at: number; nodes: Record<string, number> };

/** Apply an authoritative shared view onto the local mirror. */
function applyShared(view: Map<string, FleetIpTable>, users?: Iterable<string>): void {
  for (const [user, table] of view) {
    const previous = fleetIps.get(user);
    for (const [ip, row] of Object.entries(table)) {
      const bytes = previous?.[ip]?.bytes;
      if (bytes && !row.bytes) Object.assign(row, { bytes });
    }
    if (Object.keys(table).length) fleetIps.set(user, table as never);
    else fleetIps.delete(user);
  }
  // Users we asked about but that came back empty are genuinely gone.
  for (const user of users ?? []) if (!view.has(user)) fleetIps.delete(user);
}

/** Refresh accounts whose devices live on nodes reporting to ANOTHER replica.
 *  Fire-and-forget: a heartbeat never waits on it. */
function pullShared(at: number): void {
  if (!sharedFleetIpsEnabled() || sharedPullInFlight) return;
  if (at - lastSharedPull < IP_SWEEP_MS) return;
  lastSharedPull = at;
  sharedPullInFlight = true;
  void readSharedFleetIps(at, IP_WINDOW_MS)
    .then((view) => {
      if (!view) return;
      // Wholesale replace: the shared registry is authoritative once enabled,
      // so an account that vanished from it must vanish here too.
      for (const user of Array.from(fleetIps.keys())) if (!view.has(user)) fleetIps.delete(user);
      applyShared(view);
    })
    .catch(() => {})
    .finally(() => {
      sharedPullInFlight = false;
    });
}

/** Drop stale rows for EVERY user, not only those who happened to appear in
 *  the current report. Without this, a user who disconnects from every node
 *  keeps their row in memory until the blunt 5000-entry cap wipes everyone. */
export function sweepFleetIps(at: number) {
  if (at - lastFleetIpSweep < IP_SWEEP_MS) return;
  lastFleetIpSweep = at;
  pullShared(at);
  for (const [user, table] of fleetIps) {
    let touched = false;
    for (const [ip, row] of Object.entries(table)) {
      for (const [nid, seen] of Object.entries(row.nodes)) {
        if (at - seen > IP_WINDOW_MS) {
          delete row.nodes[nid];
          touched = true;
        }
      }
      if (Object.keys(row.nodes).length === 0 || at - row.at > IP_WINDOW_MS) {
        delete table[ip];
        markIpDeleted(user, ip);
        void forgetSharedFleetIp(user, ip);
        touched = true;
      }
    }
    if (!touched) continue;
    if (Object.keys(table).length) fleetIps.set(user, table);
    else fleetIps.delete(user);
  }
}


/** Fold one node's per-user IP report into the fleet registry.
 *  Each heartbeat is a FULL authoritative snapshot of what this node sees,
 *  so anything this node reported before and no longer reports is removed
 *  immediately instead of aging out. */
/** What each reporting plane last claimed, keyed `nodeId#plane` -> user -> IPs.
 *
 *  A node reports IPs from two independently-timed sources: the main heartbeat
 *  (Xray) and the SSH usage reporter. Both used to be treated as a full
 *  authoritative snapshot for the node, so whichever landed last deleted the
 *  other plane's IPs — the visible device list flapped and "2 IPs" rendered as
 *  one plus a "+1" badge. Remember each plane's last snapshot and let a plane
 *  retract only the IPs it itself contributed. */
export const planeIps = new Map<string, Map<string, Set<string>>>();

export function recordUserIps(
  nodeId: string,
  report: Record<string, string[]>,
  conns?: Record<string, Record<string, number>>,
  plane: "xray" | "ssh" = "xray",
  bytes?: Record<string, Record<string, { up?: number; down?: number }>>,
) {
  const at = Date.now();
  sweepFleetIps(at);
  const planeKey = `${nodeId}#${plane}`;
  const prevPlane = planeIps.get(planeKey) ?? new Map<string, Set<string>>();

  // Claims held by the OTHER planes of this same node, inverted once per call
  // (`user#ip` -> claimed). Previously this was recomputed with
  // Array.from(planeIps.entries()).some(...) inside the per-(user, ip) loop,
  // i.e. O(users x ips x nodes) allocation + scan on every heartbeat.
  const otherPlaneClaims = new Set<string>();
  for (const [k, m] of planeIps) {
    if (k === planeKey || !k.startsWith(`${nodeId}#`)) continue;
    for (const [u, ips] of m) for (const ip of ips) otherPlaneClaims.add(`${u}#${ip}`);
  }

  // Normalised current snapshot: user -> set of IPs this node sees right now.
  const snapshot = new Map<string, Set<string>>();
  for (const [userRaw, listRaw] of Object.entries(report)) {
    const user = String(userRaw).trim();
    if (!user) continue;
    const list = Array.isArray(listRaw) ? listRaw.slice(0, 200) : [];
    const set = snapshot.get(user) ?? new Set<string>();
    for (const ipRaw of list) {
      const ip = String(ipRaw).trim();
      if (ip) set.add(ip);
    }
    snapshot.set(user, set);
  }

  // 1. Subtractive pass over EVERY user, including users this node stopped
  //    reporting entirely (a full disconnect omits the user from `report`).
  for (const [user, table] of Array.from(fleetIps.entries())) {
    const current = snapshot.get(user);
    let touched = false;
    for (const [ip, row] of Object.entries(table)) {
      const stillHere = current?.has(ip) ?? false;
      // Only retract IPs this plane itself last reported. An IP another plane
      // on the same node contributed stays until that plane drops it (or the
      // TTL sweep below expires it).
      const mine = prevPlane.get(user)?.has(ip) ?? false;
      const claimedElsewhere = otherPlaneClaims.has(`${user}#${ip}`);
      if (row.nodes[nodeId] !== undefined && !stillHere && mine && !claimedElsewhere) {
        delete row.nodes[nodeId];
        touched = true;
      }
      for (const [nid, seen] of Object.entries(row.nodes)) {
        if (at - seen > IP_WINDOW_MS) {
          delete row.nodes[nid];
          touched = true;
        }
      }
      if (Object.keys(row.nodes).length === 0 || at - row.at > IP_WINDOW_MS) {
        delete table[ip];
        markIpDeleted(user, ip);
        touched = true;
      }
    }
    if (!touched) continue;
    if (Object.keys(table).length) fleetIps.set(user, table);
    else fleetIps.delete(user);
  }

  // 2. Additive pass for what this node currently sees.
  for (const [user, set] of snapshot) {
    const table = fleetIps.get(user) ?? {};
    for (const ip of set) {
      const row = table[ip] ?? { at, nodes: {} };
      row.at = at;
      row.nodes[nodeId] = at;
      // Remember which plane saw it, so a same-named SSH/Xray pair does not
      // show each other's devices.
      row.planes = { ...(row.planes ?? {}), [plane]: at };
      // How many live tunnels this node currently serves from that IP.
      const n = Math.max(1, Math.round(Number(conns?.[user]?.[ip] ?? 1)) || 1);
      row.conns = { ...(row.conns ?? {}), [nodeId]: n };
      const measured = bytes?.[user]?.[ip];
      if (measured) {
        const up = Number(measured.up);
        const down = Number(measured.down);
        row.bytes = { ...(row.bytes ?? {}), [nodeId]: {
          ...(Number.isFinite(up) && up >= 0 ? { up } : {}),
          ...(Number.isFinite(down) && down >= 0 ? { down } : {}),
        } };
      }
      table[ip] = row;

    }
    if (Object.keys(table).length) {
      fleetIps.set(user, table);
      // Mirror survivors to disk — buffered and flushed as one batched write
      // on a short timer instead of one synchronous write per row per beat.
      for (const ip of Object.keys(table)) markIpDirty(user, ip);
    } else {
      fleetIps.delete(user);
    }
  }

  // 3. Publish this plane's snapshot into the SHARED registry (item A). The
  //    Lua script does the retract-then-add atomically, so two replicas
  //    merging different nodes' reports for the same account can never both
  //    observe a half-applied state and disagree about the cap. The returned
  //    view is authoritative and overwrites the local mirror for these users.
  if (sharedFleetIpsEnabled()) {
    const shared = new Map<string, Map<string, number>>();
    for (const [user, set] of snapshot) {
      const m = new Map<string, number>();
      for (const ip of set) {
        m.set(ip, Math.max(1, Math.round(Number(conns?.[user]?.[ip] ?? 1)) || 1));
      }
      shared.set(user, m);
    }
    // Users this plane reported last time but not now still need a merge call,
    // otherwise their retraction never reaches the other replicas.
    const retracted = Array.from(prevPlane.keys()).filter((u) => !shared.has(u));
    const touched = [...shared.keys(), ...retracted];
    void mergeSharedFleetIps({
      nodeId,
      plane,
      snapshot: shared,
      retracted,
      now: at,
      windowMs: IP_WINDOW_MS,
      bytes,
    })
      .then((view) => {
        if (view) applyShared(view, touched);
      })
      .catch(() => {
        /* Redis blip — the local mirror above already holds this node's view */
      });
  }

  planeIps.set(planeKey, snapshot);
  if (planeIps.size > 5000) planeIps.clear();


  if (fleetIps.size > 5000) fleetIps.clear();
}

/** Build the authoritative session list for a beat.
 *
 *  Agents differ in what they can measure: some push a full `sessions` array
 *  with client IPs, some only push `onlineUsers` + `userIps`. The panel used
 *  to show "1 user online" with a blank IP in the second case. Here we merge
 *  every signal the node gave us so a session ALWAYS carries an IP when the
 *  node knows one, and users reported online without a session row still get
 *  a row synthesised from their reported IPs. */
export function mergeSessions(
  reported: NodeSession[] | undefined,
  onlineUsers: string[],
  userIps: Record<string, string[]> | undefined,
  fallback: NodeSession[],
): NodeSession[] {
  const ipsFor = (user: string): string[] => {
    const raw = userIps?.[user];
    return Array.isArray(raw) ? raw.map((v) => String(v).trim()).filter(Boolean) : [];
  };
  const onlineSet = new Set(onlineUsers.map(String).filter(Boolean));
  const base = Array.isArray(reported)
    ? reported.slice(0, 250).map((s) => ({
        accountId: String(s?.accountId ?? ""),
        user: String(s?.user ?? ""),
        ip: String(s?.ip ?? ""),
        protocol: String(s?.protocol ?? ""),
        transport: String(s?.transport ?? ""),
        service: String(s?.service ?? ""),
        since: num(s?.since),
      }))
    : // A beat without a `sessions` list may only carry forward sessions of
      // users it still reports online. Copying every previous row kept a
      // disconnected customer "online" forever: each copy was re-stamped
      // with the new beat's time and copied again on the next beat.
      fallback
        .filter((s) => onlineSet.has(String(s.accountId ?? "")) || onlineSet.has(String(s.user ?? "")))
        .map((s) => ({ ...s }));

  // Backfill blank IPs from the node's own userIps report.
  const takenByUser = new Map<string, Set<string>>();
  for (const s of base) {
    const identity = s.accountId || s.user;
    if (!identity) continue;
    if (!s.ip) {
      const free = ipsFor(identity).find((ip) => !takenByUser.get(identity)?.has(ip));
      if (free) s.ip = free;
    }
    if (s.ip) {
      const set = takenByUser.get(identity) ?? new Set<string>();
      set.add(s.ip);
      takenByUser.set(identity, set);
    }
  }

  // Users the node says are online but never listed as a session row.
  const at = Math.floor(Date.now() / 1000);
  for (const user of onlineUsers) {
    const ips = ipsFor(user);
    const seen = takenByUser.get(user) ?? new Set<string>();
    if (seen.size === 0 && ips.length === 0) {
      if (!base.some((s) => (s.accountId || s.user) === user)) {
        base.push({ accountId: user, user, ip: "", protocol: "", transport: "", service: "", since: at });
      }
      continue;
    }
    for (const ip of ips) {
      if (seen.has(ip)) continue;
      const template = base.find((s) => (s.accountId || s.user) === user);
      base.push({ ...template, accountId: user, user: template?.user || user, ip, since: template?.since || at });
      seen.add(ip);
    }
    takenByUser.set(user, seen);
  }

  return base.slice(0, 250);
}

/** username -> { ipLimit, telegramId }, from the user sets we pushed. */
export function ipCaps(): Record<string, IpCap> {
  const out: Record<string, IpCap> = {};
  for (const entry of userSets.values()) {
    for (const plane of [entry.users.xray, entry.users.ssh, entry.users.zivpn]) {
      for (const uRaw of plane as Array<Record<string, unknown>>) {
        const name = String((uRaw as { username?: unknown })?.username ?? "").trim();
        if (!name) continue;
        const cap = num((uRaw as { ipLimit?: unknown })?.ipLimit);
        const tg = String((uRaw as { telegramId?: unknown })?.telegramId ?? "").trim();
        const prev = out[name];
        out[name] = {
          // Strictest cap wins if the planes disagree.
          limit: prev?.limit ? Math.min(prev.limit, cap || prev.limit) : cap,
          telegramId: tg || prev?.telegramId,
        };
      }
    }
  }
  return out;
}

/** Devices this node must drop right now.
 *
 *  Multi-login is an account-level offence, but the penalty is device-level:
 *  the panel merges every node's device list, keeps the most recently seen
 *  devices up to the cap and bans ONLY the surplus addresses of THAT account
 *  for the configured window. A new address connecting to the same account is
 *  never banned, and no other account is ever affected — the verdict is keyed
 *  by (account, ip), never by ip alone.
 *
 *  Whether the ACCOUNT itself is restricted on top of that is decided by the
 *  admin's "IP Strike Account Ban" policy (ip-strike-policy.server.ts). */
export function ipBansFor(nodeId: string): Record<string, string[]> {
  const violations = evaluateIpViolations({
    fleetIps,
    caps: ipCaps(),
    windowMs: IP_WINDOW_MS,
    policy: ipStrikePolicy(),
  });
  return bansForNode(violations, nodeId);
}

/** Per-account IP-strike badge data for the panel UI (username -> row). */
export function readIpStrikeBadges(): Record<
  string,
  {
    strikes: number;
    offendingIps: string[];
    bannedUntil: number;
    cooldownUntil: number;
    accountBanned: boolean;
    limit?: number;
  }
> {
  const out: Record<
    string,
    {
      strikes: number;
      offendingIps: string[];
      bannedUntil: number;
      cooldownUntil: number;
      accountBanned: boolean;
      limit?: number;
    }
  > = {};
  const now = Date.now();
  for (const row of readIpStrikes()) {
    const bans: Record<string, number> = row.bannedIps ?? {};
    const offendingIps = Object.keys(bans).filter((ip) => (bans[ip] ?? 0) > now);
    const bannedUntil = offendingIps.reduce((m, ip) => Math.max(m, bans[ip] ?? 0), 0);

    // The badge lives as long as the cooldown or an active IP ban does.
    if (!offendingIps.length && row.cooldownUntil <= now && !row.suspended) continue;
    out[row.user] = {
      strikes: row.strikes,
      offendingIps,
      bannedUntil,
      cooldownUntil: row.cooldownUntil,
      accountBanned: Boolean(row.suspended),
      limit: row.limit,
    };
  }
  return out;
}


/** Fleet-wide "refuse this account everywhere" verdicts.
 *
 *  A quota belongs to the ACCOUNT, not to a node. Each node only ever sees its
 *  own bytes, so a 1 GB account spread over ten nodes never tripped any single
 *  node's local check — the panel row flipped to Suspended while the user kept
 *  browsing. This sums the merged per-node ledger for every account, compares it
 *  against the quota we pushed, and returns { username|accountId: reason }. The
 *  agent applies it before admitting any traffic, and it rides EVERY heartbeat
 *  so the verdict lands within one beat of the quota being crossed — no user-set
 *  push, no admin action, no front-end involvement required.
 */
export function fleetBlocks(): Record<string, string> {
  // account key -> fleet bytes (down + up across every node).
  const used = new Map<string, number>();
  for (const perUser of userTotals.values()) {
    for (const [user, bytes] of Object.entries(perUser)) {
      const name = String(user || "").trim();
      if (!name) continue;
      used.set(name, (used.get(name) ?? 0) + Math.max(0, num(bytes)));
    }
  }

  const out: Record<string, string> = {};
  for (const entry of userSets.values()) {
    for (const plane of [entry.users.xray, entry.users.ssh, entry.users.zivpn]) {
      for (const raw of plane as Array<Record<string, unknown>>) {
        const name = String(raw?.username ?? "").trim();
        if (!name) continue;
        const accountId = String(raw?.accountId ?? "").trim();
        const stamp = (reason: string) => {
          out[name] = reason;
          if (accountId) out[accountId] = reason;
        };

        const status = String(raw?.status ?? "").trim().toLowerCase();
        const blockedReason = String(raw?.blockedReason ?? "").trim().toLowerCase();
        if (
          blockedReason ||
          ["suspended", "locked", "disabled", "deactivated", "expired", "banned"].includes(status)
        ) {
          stamp(blockedReason || status || "suspended");
          continue;
        }

        const expiresAt = String(raw?.expiresAt ?? "").trim();
        if (expiresAt) {
          const at = Date.parse(expiresAt);
          if (Number.isFinite(at) && at <= Date.now()) {
            stamp("expired");
            continue;
          }
        }

        const quotaGb = num(raw?.quotaGb);
        if (quotaGb <= 0) continue;
        // usedBytes is what the panel believed at push time; the live ledger sum
        // is newer. Trust whichever is larger so a restart can't hand back free
        // traffic.
        const total = Math.max(used.get(name) ?? 0, Math.max(0, num(raw?.usedBytes)));
        if (total >= quotaGb * 1024 ** 3) stamp("quota");
      }
    }
  }
  return out;
}


/** Combined device count per account across every node (for the UI). */
export function readFleetIps(): Record<
  string,
  {
    ips: string[];
    byNode: Record<string, number>;
    devices: { ip: string; nodes: string[]; at: number; conns: number; svc?: string[]; up?: number; down?: number; measurementsByNode?: Record<string, { conns: number; up?: number; down?: number }> }[];
  }
> {
  const at = Date.now();
  sweepFleetIps(at);
  const out: Record<
    string,
    {
      ips: string[];
      byNode: Record<string, number>;
      devices: { ip: string; nodes: string[]; at: number; conns: number; svc?: string[]; up?: number; down?: number; measurementsByNode?: Record<string, { conns: number; up?: number; down?: number }> }[];
    }
  > = {};
  for (const [user, table] of fleetIps) {
    const ips: string[] = [];
    const byNode: Record<string, number> = {};
    // Per-device rows so the UI can say WHICH ip sits on WHICH node.
    const devices: { ip: string; nodes: string[]; at: number; conns: number; svc?: string[]; up?: number; down?: number; measurementsByNode?: Record<string, { conns: number; up?: number; down?: number }> }[] = [];
    for (const [ip, row] of Object.entries(table)) {
      if (at - row.at > IP_WINDOW_MS) continue;
      ips.push(ip);
      const nodes = Object.entries(row.nodes)
        .filter(([, seen]) => at - seen <= IP_WINDOW_MS)
        .sort((a, b) => b[1] - a[1])
        .map(([n]) => n);
      // No node still claims this IP inside the freshness window: the device is
      // gone. Reporting it anyway is what showed "1/5" with nobody connected.
      if (!nodes.length) {
        ips.pop();
        continue;
      }
      // A shared IP can carry several tunnels — count connections, not rows.
      let conns = 0;
      for (const n of nodes) {
        const c = Math.max(1, Math.round(Number(row.conns?.[n] ?? 1)) || 1);
        byNode[n] = (byNode[n] ?? 0) + c;
        conns += c;
      }
      const svc = Object.entries(row.planes ?? {})
        .filter(([, seen]) => at - Number(seen) <= IP_WINDOW_MS)
        .map(([p]) => p);
      const measured = nodes.map((node) => row.bytes?.[node]).filter((value) => value !== undefined);
      const sum = (direction: "up" | "down") => measured.some((value) => value?.[direction] !== undefined)
        ? measured.reduce((total, value) => total + (value?.[direction] ?? 0), 0) : undefined;
      devices.push({ ip, nodes, at: row.at, conns: Math.max(1, conns), measurementsByNode: Object.fromEntries(nodes.map(node => [node, { conns: Math.max(1, Number(row.conns?.[node]) || 1), ...row.bytes?.[node] }])), ...(svc.length ? { svc } : {}),
        ...(measured.length ? { up: sum("up"), down: sum("down") } : {}) });
    }
    devices.sort((a, b) => b.at - a.at);
    if (ips.length) out[user] = { ips, byNode, devices };
  }
  return out;
}
