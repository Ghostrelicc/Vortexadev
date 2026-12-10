// Per-user traffic as measured on the nodes themselves.
//
// Each agent reads real Xray/SSH counters and pushes per-user byte deltas with
// every heartbeat. The panel accrues those into a cumulative ledger keyed by
// nodeId → account UUID (legacy agents used username). This store polls that ledger so the UI can answer the
// question "which node did this user's traffic actually go through?".

import { useEffect, useState } from "react";
import { getFeed, type ArchivedUsage } from "./node-feed";
import { listNodes } from "./nodes-store";
import { startPoll } from "./poll";

/** Id of the panel box itself. Its per-account bytes come from the panel DB
 *  (no agent runs there), so it must never be double-counted with the ledger. */
let __masterCache: { rows: unknown; id: string } | null = null;
export function masterNodeId(): string {
  try {
    // listNodes() is memoized on the raw registry payload, so the identity of
    // the returned array is stable until the fleet actually changes — use it
    // as the cache key instead of re-scanning per account.
    const rows = listNodes();
    if (__masterCache && __masterCache.rows === rows) return __masterCache.id;
    const id = rows.find((n) => n.isMaster)?.id ?? "";
    __masterCache = { rows, id };
    return id;
  } catch {
    return "";
  }
}


export type { ArchivedUsage };

const EMPTY_ARCHIVE: ArchivedUsage = { total: 0, xray: 0, ssh: 0, zivpn: 0 };

export type NodeUserTotals = Record<string, Record<string, number>>;
type NodeUserProtoTotals = Record<string, Record<string, ProtoUsage>>;

let cache: NodeUserTotals = {};
let protoCache: NodeUserProtoTotals = {};
let archiveCache: ArchivedUsage = EMPTY_ARCHIVE;
let archiveByNodeCache: Record<string, ArchivedUsage> = {};
let started = false;
const subs = new Set<(v: NodeUserTotals) => void>();
const archiveSubs = new Set<(v: ArchivedUsage) => void>();

function emit() {
  for (const fn of subs) fn(cache);
}

async function pull() {
  // Reads the shared push snapshot — no per-store request, no DB query.
  const feed = await getFeed();
  if (feed.archived !== archiveCache) {
    archiveCache = feed.archived ?? EMPTY_ARCHIVE;
    for (const fn of archiveSubs) fn(archiveCache);
  }
  archiveByNodeCache = feed.archivedByNode ?? {};
  const next = ratchet(cache, feed.userTotals);
  // The per-plane split feeds the protocol-scoped account figure, so it needs
  // the same high-water treatment: a combined total that holds while its split
  // dips would make the account card read lower than the node card.
  protoCache = ratchetProto(protoCache, feed.userTotalsByProto);

  if (next === cache) return;
  cache = next;
  emit();
}

/** Usage may never read LOWER than what we already showed.
 *
 *  The ledger is cumulative, so a smaller number for a key can only mean a
 *  partial/lagging snapshot (a node beat that hasn't landed yet, a key missing
 *  from this payload). Those would make a user's total visibly go backwards on
 *  one screen while another screen still shows the higher figure. We therefore
 *  keep the maximum per (node, user).
 *
 *  An explicit reset is the one legitimate way down, and it lands as an exact
 *  zero (or the key disappearing along with the whole node), so a 0 is always
 *  accepted verbatim. */
function ratchet(prev: NodeUserTotals, next: NodeUserTotals | undefined): NodeUserTotals {
  if (!next) return prev;
  if (next === prev) return prev;
  let changed = false;
  const out: NodeUserTotals = {};
  for (const nodeId of Object.keys(next)) {
    const incoming = next[nodeId] ?? {};
    const before = prev[nodeId];
    if (!before) {
      out[nodeId] = incoming;
      changed = true;
      continue;
    }
    const merged: Record<string, number> = { ...incoming };
    for (const user of Object.keys(before)) {
      const was = before[user] ?? 0;
      const now = merged[user];
      // Missing key = not reported this beat; a positive-but-smaller value =
      // stale snapshot. Both hold at the high-water mark. Zero = real reset.
      if (now === undefined) merged[user] = was;
      else if (now > 0 && now < was) merged[user] = was;
    }
    out[nodeId] = merged;
    if (!changed) {
      const keys = Object.keys(merged);
      changed =
        keys.length !== Object.keys(before).length ||
        keys.some((k) => merged[k] !== before[k]);
    }
  }
  // A node that vanished from the payload keeps its last known totals; only an
  // explicit reset (which sends the node with zeroed users) clears them.
  for (const nodeId of Object.keys(prev)) {
    if (!(nodeId in out)) {
      out[nodeId] = prev[nodeId]!;
    }
  }
  if (!changed && Object.keys(out).length === Object.keys(prev).length) return prev;
  return out;
}


function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  void pull();
  startPoll(pull, 12_000, {
    pushKinds: ["node.usage", "user.usage"],
    // A dropped node.usage broadcast used to freeze this cache for a full
    // minute; any other stream message now refreshes it within ~2 s.
    refreshOnAnyPush: true,
  });
}

export function useNodeUserTotals(): NodeUserTotals {
  const [value, setValue] = useState<NodeUserTotals>(cache);
  useEffect(() => {
    start();
    subs.add(setValue);
    setValue(cache);
    return () => {
      subs.delete(setValue);
    };
  }, []);
  return value;
}

/** Traffic that stayed on the books after its node or user was deleted. */
export function useArchivedUsage(): ArchivedUsage {
  const [value, setValue] = useState<ArchivedUsage>(archiveCache);
  useEffect(() => {
    start();
    archiveSubs.add(setValue);
    setValue(archiveCache);
    return () => {
      archiveSubs.delete(setValue);
    };
  }, []);
  return value;
}

/** Ledger key suffix used for a DELETED node. Its per-user bytes are kept so
 *  nobody's usage drops when an admin removes a node. */
export const RETIRED_LEDGER_SUFFIX = "#retired";

export function isRetiredLedgerKey(key: string): boolean {
  return String(key ?? "").endsWith(RETIRED_LEDGER_SUFFIX);
}

/** Bytes a single user moved, split per node (only nodes that saw traffic). */
export function usageByNode(
  totals: NodeUserTotals,
  username: string,
): Array<{ nodeId: string; bytes: number }> {
  return Object.entries(totals)
    .map(([nodeId, users]) => ({ nodeId, bytes: Number(users?.[username] ?? 0) }))
    .filter((r) => r.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes);
}

/** Total bytes the fleet measured for a user across every node. */
export function usageTotal(totals: NodeUserTotals, username: string): number {
  return usageByNode(totals, username).reduce((s, r) => s + r.bytes, 0);
}

/** Bytes split per node for every identity an account may be reported under.
 * A node can use either the panel username or the Linux login; take the larger
 * value on that node (same traffic, two aliases), then add independent nodes. */
export function usageByNodeForNames(
  totals: NodeUserTotals,
  ...names: Array<string | undefined>
): Array<{ nodeId: string; bytes: number }> {
  const valid = [...new Set(names.map((name) => String(name ?? "").trim()).filter(Boolean))];
  return Object.entries(totals)
    .map(([nodeId, users]) => ({
      nodeId,
      bytes: valid.reduce((largest, name) => Math.max(largest, Number(users?.[name] ?? 0)), 0),
    }))
    .filter((row) => row.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes);
}

/* combinedUsedBytes() lived here. It returned Math.max(panel, measured) over
 * a username-keyed merge, which both ignored the protocol scope and let a
 * stale panel figure win over the measured ledger. accountScopedUsedBytes()
 * below is the single authority. */

/** Single source of truth for "how much has an account used", fleet-wide.
 *  Every screen (dashboard, accounts list, account detail, node pages) must go
 *  through this so one place never reads 80 GB while another reads 100 GB. */
export function accountUsedBytes(
  acct:
    | { id?: string; usedBytes?: number; username?: string; loginUsername?: string; protocol?: string }
    | null
    | undefined,
  totals: NodeUserTotals,
  knownMasterId?: string,
): number {
  if (!acct) return 0;
  // Protocol-scoped whenever the nodes report a split. Two accounts can share
  // a username (one SSH, one VLESS): the combined ledger is keyed by username
  // only, so both rows used to read the SAME merged figure — the fleet total
  // then counted that traffic twice and each account showed the other's bytes
  // on top of its own ("xray shows double download").
  return accountScopedUsedBytes(
    Number(acct.usedBytes ?? 0),
    totals,
    acct.protocol,
    String(acct.username ?? ""),
    acct.loginUsername,
    acct.id,
    knownMasterId ?? masterNodeId(),
  );
}

/** Combined VPN traffic for the whole fleet = sum of every account's total. */
export function fleetUsedBytes(
  accounts:
    Array<{ usedBytes?: number; username?: string; loginUsername?: string }> | null | undefined,
  totals: NodeUserTotals,
  archived?: ArchivedUsage | null,
): number {
  const master = masterNodeId();
  const live = (accounts ?? []).reduce((sum, a) => sum + accountUsedBytes(a, totals, master), 0);
  // Deleted nodes/users keep contributing to the combined figure.
  return live + Math.max(0, Number(archived?.total ?? 0));
}

/** Retired usage (deleted users) still attributed to one node. */
export function retiredForNode(nodeId: string | undefined): ArchivedUsage {
  if (!nodeId) return EMPTY_ARCHIVE;
  return archiveByNodeCache[nodeId] ?? EMPTY_ARCHIVE;
}

/** Combined VPN bytes every user moved on one node (all users summed).
 *
 *  `accounts` is optional but should be passed wherever it is available: a
 *  node can report one account under several keys (UUID, panel username,
 *  Linux login) and summing those aliases double-counts the same bytes. */
export function nodeTotalBytes(
  totals: NodeUserTotals,
  nodeId: string,
  accounts?: Array<{ id?: string; username?: string; loginUsername?: string }> | null,
): number {
  const users = totals[nodeId];
  const aliasOf = new Map<string, string>();
  for (const a of accounts ?? []) {
    const id = String(a.id ?? a.username ?? "").trim();
    if (!id) continue;
    for (const alias of [a.id, a.username, a.loginUsername]) {
      const k = String(alias ?? "").trim();
      if (k) aliasOf.set(k, id);
    }
  }
  const perIdentity = new Map<string, number>();
  for (const [key, v] of Object.entries(users ?? {})) {
    const identity = aliasOf.get(key) ?? key;
    perIdentity.set(identity, Math.max(perIdentity.get(identity) ?? 0, Math.max(0, Number(v ?? 0))));
  }
  const live = [...perIdentity.values()].reduce((s, v) => s + v, 0);
  // Users deleted since still count: their bytes were paid for on this node.
  return live + Math.max(0, Number(retiredForNode(nodeId).total ?? 0));
}


export type ProtoGroup = "xray" | "ssh" | "zivpn";
export type ProtoUsage = Record<ProtoGroup, number>;

/** Which service group an account's protocol belongs to. */
export function protoGroupOf(protocol: string | undefined): ProtoGroup {
  if (protocol === "ssh") return "ssh";
  if (protocol === "zivpn") return "zivpn";
  return "xray";
}

/** Bytes measured for ONE protocol group across the fleet, for every identity
 *  an account is reported under. Two accounts can share a username (one SSH,
 *  one Xray); the combined ledger cannot tell them apart, the per-protocol one
 *  can — so each account only ever shows the traffic of its own service. */
export function protoUsedBytesForNames(
  group: ProtoGroup,
  ...names: Array<string | undefined>
): number {
  const valid = [...new Set(names.map((n) => String(n ?? "").trim()).filter(Boolean))];
  if (!valid.length) return 0;
  let total = 0;
  for (const users of Object.values(protoCache ?? {})) {
    let onNode = 0;
    for (const name of valid) {
      onNode = Math.max(onNode, Math.max(0, Number(users?.[name]?.[group] ?? 0)));
    }
    total += onNode;
  }
  return total;
}

/** True when the nodes reported a per-protocol split for this identity, i.e.
 *  `protoUsedBytesForNames` is trustworthy for it. When `group` is given, only
 *  that plane counts: an SSH account whose twin (same username, Xray service)
 *  has a split must NOT be considered "split-covered", otherwise it reads 0. */
export function hasProtoSplitForNames(
  group: ProtoGroup | undefined,
  ...names: Array<string | undefined>
): boolean {
  const valid = [...new Set(names.map((n) => String(n ?? "").trim()).filter(Boolean))];
  for (const users of Object.values(protoCache ?? {})) {
    for (const name of valid) {
      const split = users?.[name];
      if (!split) continue;
      if (group) {
        if (Number(split[group]) > 0) return true;
      } else if (Number(split.xray) || Number(split.ssh) || Number(split.zivpn)) {
        return true;
      }
    }
  }
  return false;
}

/** Bytes one identity moved on ONE node, protocol-scoped when the node reports
 *  a split. Identity resolution is by account UUID (the stable id the nodes
 *  key their counters by); the username is only a display/SSH-login label. */
function nodeBytesForAccount(
  totals: NodeUserTotals,
  nodeId: string,
  group: ProtoGroup,
  accountId: string,
  names: string[],
): number {
  const split = (protoCache ?? {})[nodeId] ?? {};
  const users = (totals ?? {})[nodeId] ?? {};
  // The canonical account uuid is the only ledger key.
  for (const key of accountId ? [accountId] : []) {
    const s = split[key];
    if (s && (Number(s.xray) || Number(s.ssh) || Number(s.zivpn))) {
      return Math.max(0, Number(s[group] ?? 0));
    }
    const flat = Math.max(0, Number(users?.[key] ?? 0));
    if (flat > 0) return flat;
  }
  let scoped = 0;
  let hasSplitHere = false;
  for (const name of names) {
    const s = split[name];
    if (!s) continue;
    if (Number(s.xray) || Number(s.ssh) || Number(s.zivpn)) hasSplitHere = true;
    scoped = Math.max(scoped, Math.max(0, Number(s[group] ?? 0)));
  }
  if (hasSplitHere) return scoped;
  // Another service plane owns this username somewhere in the fleet (an SSH and
  // an Xray account can share a name): never credit the twin's bytes here.
  if (names.length && hasProtoSplitForNames(undefined, ...names)) return 0;
  return names.reduce((largest, n) => Math.max(largest, Math.max(0, Number(users?.[n] ?? 0))), 0);
}

/** Fleet usage for an account: the panel's own (local-node) counter PLUS every
 *  remote node's measured ledger.
 *
 *  This used to be `Math.max(panelUsedBytes, measured)`. The panel figure only
 *  ever covers traffic proxied by the panel box itself, so 200 MB moved on a
 *  remote node stayed invisible until it exceeded the local total — the "usage
 *  on other nodes doesn't count" bug. The local node is measured by the panel
 *  DB, every other node by its own agent ledger, and the two are disjoint, so
 *  they add. Within the local node we still take the larger of the two views
 *  (DB vs. ledger) because they describe the same bytes. */
export function accountScopedUsedBytes(
  panelUsedBytes: number,
  totals: NodeUserTotals,
  protocol: string | undefined,
  username: string,
  loginUsername?: string,
  accountId?: string,
  /** Resolve the master node ONCE per render/poll tick and pass it in. */
  knownMasterId?: string,
): number {
  const group = protoGroupOf(protocol);
  const uuid = String(accountId ?? "").trim();
  const names = [...new Set([username, loginUsername].map((n) => String(n ?? "").trim()).filter(Boolean))];
  const panel = Math.max(0, Number(panelUsedBytes ?? 0));
  const masterId = knownMasterId ?? masterNodeId();

  let localMeasured = 0;
  let remote = 0;
  // One physical node can appear under more than one ledger key (id vs
  // hostname, different casing/whitespace). Summing every key double-counts
  // the SAME bytes, which is how quota burned twice as fast as real traffic.
  // Collapse to one figure per canonical node key and keep the largest view.
  const perNode = new Map<string, number>();
  for (const nodeId of Object.keys({ ...(totals ?? {}), ...(protoCache ?? {}) })) {
    const bytes = nodeBytesForAccount(totals, nodeId, group, uuid, names);
    if (bytes <= 0) continue;
    const key = String(nodeId).trim().toLowerCase();
    perNode.set(key, Math.max(perNode.get(key) ?? 0, bytes));
  }
  const masterKey = String(masterId ?? "").trim().toLowerCase();
  for (const [key, bytes] of perNode) {
    if (masterKey && key === masterKey) localMeasured = Math.max(localMeasured, bytes);
    else remote += bytes;
  }

  // Node ledgers are the ONLY source of truth. The old panel counter (a
  // pre-agent, legacy figure) is gone: it replayed stale Xray totals and kept
  // growing while the account was disconnected. Nodes must run the current
  // agent — a node that never reports simply contributes 0.
  void panel;
  return localMeasured + remote;
}



/** Split the measured VPN bytes on one node (or the whole fleet when nodeId is
 */
/** Bytes ONE account moved on ONE node, protocol-scoped.
 *
 *  Identity is the account id (UUID) first: a recreated username can never
 *  inherit the deleted holder's bytes, and an SSH/Xray twin pair sharing a name
 *  stays separated. The username is only used for legacy agents that never
 *  reported an account id. */
export function accountNodeBytes(
  totals: NodeUserTotals,
  nodeId: string,
  protocol: string | undefined,
  username: string,
  loginUsername?: string,
  accountId?: string,
): number {
  const group = protoGroupOf(protocol);
  const names = [...new Set([username, loginUsername].map((n) => String(n ?? "").trim()).filter(Boolean))];
  const uuid = String(accountId ?? "").trim();
  if (!names.length && !uuid) return 0;
  return nodeBytesForAccount(totals, nodeId, group, uuid, names);
}


/* Split the measured VPN bytes on one node (or the whole fleet when nodeId is
 *  omitted) across the root protocols, by attributing each user's ledger bytes
 *  to the protocol of their account. */
export function protocolUsage(
  totals: NodeUserTotals,
  accounts:
    Array<{ id?: string; username?: string; loginUsername?: string; protocol?: string }> | null | undefined,
  nodeId?: string,
  archived?: ArchivedUsage | null,
): ProtoUsage {
  const out: ProtoUsage = { xray: 0, ssh: 0, zivpn: 0 };
  const protoScoped: Array<Record<string, ProtoUsage>> = nodeId
    ? [protoCache[nodeId] ?? {}]
    : Object.values(protoCache ?? {});
  // One account can be reported under several ledger keys on the SAME node
  // (account UUID from Xray, Linux login from the SSH reporter, panel
  // username from legacy agents). Those keys describe the SAME bytes, so
  // summing them blindly is what made the protocol cards read ~2x the fleet
  // ledger. Fold every alias of an account into one identity and take the
  // largest value each plane reported for it.
  const aliasOf = new Map<string, string>();
  for (const a of accounts ?? []) {
    const id = String(a.id ?? a.username ?? "").trim();
    if (!id) continue;
    for (const alias of [a.id, a.username, a.loginUsername]) {
      const k = String(alias ?? "").trim();
      if (k) aliasOf.set(k, id);
    }
  }
  let hasRealSplit = false;
  for (const users of protoScoped) {
    const perIdentity = new Map<string, ProtoUsage>();
    for (const [key, split] of Object.entries(users ?? {})) {
      const identity = aliasOf.get(key) ?? key;
      const cur = perIdentity.get(identity) ?? { xray: 0, ssh: 0, zivpn: 0 };
      cur.xray = Math.max(cur.xray, Math.max(0, Number(split?.xray ?? 0)));
      cur.ssh = Math.max(cur.ssh, Math.max(0, Number(split?.ssh ?? 0)));
      cur.zivpn = Math.max(cur.zivpn, Math.max(0, Number(split?.zivpn ?? 0)));
      perIdentity.set(identity, cur);
      hasRealSplit = true;
    }
    for (const v of perIdentity.values()) {
      out.xray += v.xray;
      out.ssh += v.ssh;
      out.zivpn += v.zivpn;
    }
  }

  if (hasRealSplit) {
    if (!nodeId && archived) {
      out.xray += Math.max(0, Number(archived.xray ?? 0));
      out.ssh += Math.max(0, Number(archived.ssh ?? 0));
      out.zivpn += Math.max(0, Number(archived.zivpn ?? 0));
    }
    if (nodeId) {
      const kept = retiredForNode(nodeId);
      out.xray += Math.max(0, Number(kept.xray ?? 0));
      out.ssh += Math.max(0, Number(kept.ssh ?? 0));
      out.zivpn += Math.max(0, Number(kept.zivpn ?? 0));
    }
    return out;
  }

  const scoped: Array<Record<string, number>> = nodeId
    ? [totals[nodeId] ?? {}]
    : Object.values(totals ?? {});
  const byName = new Map<string, ProtoGroup>();
  for (const a of accounts ?? []) {
    const g = protoGroupOf(a.protocol);
    if (a.id) byName.set(String(a.id), g);
    if (a.username) byName.set(String(a.username), g);
    if (a.loginUsername) byName.set(String(a.loginUsername), g);
  }
  for (const users of scoped) {
    // Same alias fold as the split path: never count one account twice
    // because a node reported it under both its UUID and its login name.
    const perIdentity = new Map<string, number>();
    for (const [name, bytes] of Object.entries(users ?? {})) {
      const v = Math.max(0, Number(bytes ?? 0));
      if (!v) continue;
      const identity = aliasOf.get(name) ?? name;
      perIdentity.set(identity, Math.max(perIdentity.get(identity) ?? 0, v));
    }
    for (const [identity, v] of perIdentity) out[byName.get(identity) ?? "xray"] += v;
  }

  // Fleet-wide view also carries the usage of deleted nodes/users.
  if (!nodeId && archived) {
    out.xray += Math.max(0, Number(archived.xray ?? 0));
    out.ssh += Math.max(0, Number(archived.ssh ?? 0));
    out.zivpn += Math.max(0, Number(archived.zivpn ?? 0));
  }
  if (nodeId) {
    const kept = retiredForNode(nodeId);
    out.xray += Math.max(0, Number(kept.xray ?? 0));
    out.ssh += Math.max(0, Number(kept.ssh ?? 0));
    out.zivpn += Math.max(0, Number(kept.zivpn ?? 0));
  }
  return out;
}

/* REMOVED — `protocolUsageResolved()` and `nodeShareBytes()` are gone on purpose.
 *
 *  `protocolUsageResolved()` invented protocol traffic: when the measured split
 *  was missing or smaller than some "fallbackTotal" it distributed the node's
 *  total across xray/ssh/zivpn using account weights (or `1` per account), and
 *  otherwise multiplied the real split by `total / sum` to force it to match
 *  another card. Both paths produced protocol bytes nobody ever measured.
 *
 *  `nodeShareBytes()` rescaled a node's authoritative total to a share of the
 *  fleet total (`fleet * node / all`), so a node's number depended on other
 *  nodes' traffic.
 *
 *  Use `protocolUsage()` (measured bytes only, 0 when unmeasured) and
 *  `nodeTotalBytes()` (alias-folded sum of that node's authoritative user
 *  ledger) instead. Do not reintroduce either helper. */


/** Same high-water rule for the per-plane (xray/ssh/zivpn) split. A plane is
 *  only allowed down to an exact zero (a reset); a smaller positive number is
 *  a lagging snapshot and is held at its previous value. */
function ratchetProto(
  prev: NodeUserProtoTotals,
  next: NodeUserProtoTotals | undefined,
): NodeUserProtoTotals {
  if (!next) return prev;
  if (next === prev) return prev;
  const planes = ["xray", "ssh", "zivpn"] as const;
  const out: NodeUserProtoTotals = {};
  for (const nodeId of new Set([...Object.keys(prev ?? {}), ...Object.keys(next)])) {
    const before = prev?.[nodeId];
    const incoming = next[nodeId];
    if (!before) {
      out[nodeId] = incoming ?? {};
      continue;
    }
    if (!incoming) {
      out[nodeId] = before;
      continue;
    }
    const merged: Record<string, ProtoUsage> = { ...incoming };
    for (const user of Object.keys(before)) {
      const was = before[user]!;
      const now = merged[user];
      if (!now) {
        merged[user] = was;
        continue;
      }
      const kept = { ...now } as ProtoUsage;
      for (const plane of planes) {
        const a = Math.max(0, Number(now[plane] ?? 0));
        const b = Math.max(0, Number(was[plane] ?? 0));
        if (a > 0 && a < b) kept[plane] = b;
      }
      merged[user] = kept;
    }
    out[nodeId] = merged;
  }
  return out;
}

/** Test hook for the monotonic usage ratchet (see `ratchet` above). */
export const __ratchetForTest = ratchet;

/** Test hook for the per-plane ratchet. */
export const __ratchetProtoForTest = ratchetProto;
