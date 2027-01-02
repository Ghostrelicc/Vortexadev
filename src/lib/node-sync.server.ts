// Server-owned node user sync.
//
// Bug B (real-user-sync brief): the ONLY thing that ever pushed accounts to a
// node was the admin's browser (`pushNodeUsers()` in nodes-store.ts), and the
// heartbeat "authoritative user set" fallback was dead code because
// `writeNodeUserSet()` had no callers. That meant a suspension, a quota lock
// or a limit change reached a node only while a tab happened to be open.
//
// This module re-homes that work in the panel process:
//   • buildNodeUserSet()  — computes the exact payload from durable state
//                           (agent accounts + KV mirrors), no browser needed
//   • pushUsersToNode()   — writes the panel-side mirror (so the node can
//                           self-heal on its next heartbeat) and then fires
//                           `users.apply` over the internal node-rpc path
//   • pushUsersToAllNodes() / pushUsersForAccount()
//
// The mirror write happens BEFORE the RPC and regardless of its outcome: a
// node that was offline, unpinned or mid-reboot pulls the same set on its
// very next heartbeat instead of drifting forever.

import { agentRead } from "@/lib/agent-read.server";
import { kvGet, kvPut } from "@/lib/panel-store.server";
import { writeNodeUserSet, readNodeUserSet } from "@/lib/heartbeat/user-sets.server";
import { getNodeBearer } from "@/lib/node-secret-vault.server";
import { agentFetch, internalAgentCall, readFleetUsage, type AgentCall } from "@/lib/fleet.server";
import { buildNodePolicyServer } from "@/lib/node-policy.server";
import { mapNodesParallel } from "@/lib/node-cache";
import {
  scopeAllowsNodeRef,
  scopeExplicitlyPicksNode,
  type ScopeNodeRef,
} from "@/lib/account-scope-match";
import { internalAuthToken } from "@/lib/panel-security";
import { recordNodeApplied, type AppliedUsers } from "@/lib/node-applied-store.server";



// Browser KV routes persist under the panel:kv: namespace. Reading the bare
// names made the server-owned push builder see an empty fleet, so a valid
// /api/nodes/<id>/push-users request answered "unknown node".
const NODES_KEY = "panel:kv:nodes.v1";
const SCOPES_KEY = "panel:kv:accountScopes.v1";
const OUTBOUNDS_KEY = "panel:kv:accountOutbounds.v1";

export interface SyncNodeRow {
  id: string;
  /** Stable primary key. `id` is a human-editable, reusable label — never
   *  trust it for identity. */
  uuid?: string;
  isMaster?: boolean;
  provisioned?: boolean;
  protocols?: string[];
  panelDomain?: string;
  ip?: string;
  agentPort?: number;
  /** Cert fingerprint recorded by the installer — used to re-anchor the RPC
   *  pin when the panel restarted before the node handshakes again. */
  mTlsFingerprint?: string;
}

interface Scope {
  nodes?: string[];
  restricted?: boolean;
  protocols?: string[];
  protoByNode?: Record<string, string[]>;
}

interface OutboundScope {
  default?: string | null;
  byNode?: Record<string, string>;
  siteExemptByNode?: Record<string, boolean>;
}

interface AgentAccount {
  id: string;
  uuid?: string;
  /** Stable account-level identity. Xray sibling rows may have different
   * `id` values while sharing this UUID. */
  accountUuid?: string;
  username: string;
  password?: string;
  protocol: string;
  status?: string;
  expiresAt?: string;
  transports?: string[];
  xhttpMode?: string;
  flow?: string;
  ipLimit?: number;
  speedUpKbps?: number;
  speedDnKbps?: number;
  quotaGb?: number;
  dailyQuotaGb?: number;
  usedBytes?: number;
  lastResetAt?: string;
  blockTorrent?: boolean;
  unlockAll?: boolean;
  telegramId?: string | number;
  planNodeIds?: string[];
  /** WireGuard accounts: client PUBLIC key + stable address slot. */
  wgPublicKey?: string;
  wgIndex?: number;
}

export function readSyncNodes(): SyncNodeRow[] {
  const v = kvGet(NODES_KEY);
  return Array.isArray(v) ? (v as SyncNodeRow[]).filter((r) => r && typeof r.id === "string") : [];
}

/**
 * Resolve a node from a route param that may be EITHER the stable uuid or the
 * human label. uuid wins: a recycled label must never resolve to the node that
 * used to own it.
 */
export function findSyncNode(key: string): SyncNodeRow | undefined {
  const k = String(key ?? "").trim();
  if (!k) return undefined;
  const rows = readSyncNodes();
  return rows.find((n) => n.uuid && n.uuid === k) ?? rows.find((n) => n.id === k);
}

/**
 * Self-heal for the "node just created, the browser's mirror write is still in
 * flight" race that produced 404 `unknown node` on the first push. The caller
 * hands us the row it has locally; we adopt it only when nothing already
 * matches its uuid/id.
 */
export function upsertSyncNode(row: SyncNodeRow, options?: { clearFingerprint?: boolean }): SyncNodeRow | undefined {
  if (!row || typeof row.id !== "string" || !row.id.trim()) return undefined;
  const rows = readSyncNodes();
  const at = rows.findIndex((n) => (row.uuid && n.uuid === row.uuid) || n.id === row.id);
  if (at >= 0) {
    // Never let a THIN row blank what the stored row already knows. Handshake,
    // heartbeat and repin writers all pass partial rows, and a plain spread
    // wiped a freshly added node's addresses/domains back to empty — after
    // which pushes had no host to reach.
    const merged: Record<string, unknown> = { ...(rows[at] as unknown as Record<string, unknown>) };
    for (const [k, v] of Object.entries(row as unknown as Record<string, unknown>)) {
      const blank =
        v === undefined ||
        v === null ||
        (typeof v === "string" && !v.trim()) ||
        (Array.isArray(v) && !v.length);
      if (blank && !(merged[k] === undefined || merged[k] === null || merged[k] === "")) continue;
      merged[k] = v;
    }
    if (options?.clearFingerprint) delete merged.mTlsFingerprint;
    rows[at] = merged as unknown as SyncNodeRow;
  } else {
    rows.push(row);
  }
  kvPut(NODES_KEY, rows);
  return rows[at >= 0 ? at : rows.length - 1];
}

function readScopes(): Record<string, Scope> {
  const v = kvGet(SCOPES_KEY);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Scope>) : {};
}

/**
 * Resolve a scope across the account identities emitted by /accounts.
 *
 * Existing panels can contain scopes under either the protocol-row id or the
 * stable account UUID. The current account create/edit UI writes `a.id`, so it
 * must win when both aliases exist; otherwise an older UUID-keyed scope can
 * hide the node checkbox the admin just saved and the push builds x0/s0/z0.
 * UUID remains the compatibility fallback for migrated records.
 */
function scopeForAccount(scopes: Record<string, Scope>, account: AgentAccount): Scope | undefined {
  const normalizedScopes = new Map(
    Object.entries(scopes).map(([key, scope]) => [key.trim().toLowerCase(), scope]),
  );
  const keys = [account.id, account.accountUuid, account.uuid]
    .map((value) => String(value ?? "").trim().toLowerCase())
    .filter(Boolean);
  let empty: Scope | undefined;
  for (const key of keys) {
    const scope = normalizedScopes.get(key);
    if (!scope) continue;
    // A historical alias can retain the old empty scope while the account
    // detail page has already saved the real selection under its canonical
    // UUID (or vice versa). An empty scope is never a valid current account
    // state, so do not let it shadow a later explicit assignment and produce
    // the misleading "0 accounts scoped" local-node card.
    if (scope.restricted && Array.isArray(scope.nodes) && scope.nodes.length) {
      return scope;
    }
    empty ??= scope;
  }
  if (account.planNodeIds?.length) return { nodes: account.planNodeIds, restricted: true };
  return empty;
}

/**
 * Adopt scope entries the caller's browser holds but the panel's map does not.
 *
 * The panel builds every node's user set from `panel:kv:accountScopes.v1`. If
 * the browser's mirror write never landed (offline tab, rejected PUT, another
 * admin's snapshot merged over it), the admin sees the node ticked on the
 * account while the node reports "account has no assigned node" and the push
 * is held. The push request now carries the browser's map and we merge it in,
 * conservatively:
 *
 *   • only entries with restricted + a non-empty node list are considered,
 *   • an existing panel entry that already names nodes always wins,
 *   • nothing is ever removed here.
 */
export function reconcileScopes(incoming: unknown): string[] {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return [];
  const scopes = readScopes();
  const adopted: string[] = [];
  for (const [rawKey, rawScope] of Object.entries(incoming as Record<string, unknown>)) {
    const key = String(rawKey ?? "").trim();
    const scope = rawScope as Scope | undefined;
    if (!key || !scope || typeof scope !== "object") continue;
    if (!scope.restricted || !Array.isArray(scope.nodes) || !scope.nodes.length) continue;
    const existing = scopes[key];
    if (existing?.restricted && Array.isArray(existing.nodes) && existing.nodes.length) continue;
    scopes[key] = scope;
    adopted.push(key);
  }
  if (adopted.length) kvPut(SCOPES_KEY, scopes);
  return adopted;
}

/**
 * A scope naming this node is the admin's provisioning intent. An
 * auto-discovered row that never went through the browser assignment flow can
 * still be `provisioned: false`, which is one of the documented causes of an
 * empty user set.
 */
export function markNodeProvisionedForScopes(node: SyncNodeRow): void {
  if (node.provisioned === true) return;
  const scopes = readScopes();
  const named = Object.values(scopes).some(
    (s) => s?.restricted && scopeAllowsNodeRef(s, node as ScopeNodeRef),
  );
  if (named) upsertSyncNode({ ...node, provisioned: true });
}

function readOutboundScopes(): Record<string, OutboundScope> {
  const v = kvGet(OUTBOUNDS_KEY);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, OutboundScope>) : {};
}

/** Single shared rule — see account-scope-match.ts. Target selection
 *  (pushUsersForAccount) and the user-set builder MUST use this same function,
 *  or a node is selected as a target and then handed an empty set (or worse,
 *  never selected while the account UI says it is assigned). */
function scopeAllowsNode(scope: Scope | undefined, node: SyncNodeRow): boolean {
  return scopeAllowsNodeRef(scope, node as ScopeNodeRef);
}

function scopeAllowsProtocol(scope: Scope | undefined, nodeId: string, proto: string): boolean {
  if (scope?.protocols?.length) return scope.protocols.includes(proto);
  const list = scope?.protoByNode?.[nodeId];
  return !list || list.includes(proto);
}

function outboundForNode(scope: OutboundScope | undefined, nodeId: string) {
  if (scope && Object.prototype.hasOwnProperty.call(scope.byNode ?? {}, nodeId)) {
    return (scope.byNode ?? {})[nodeId] || null;
  }
  // A global account outbound can be stale or belong to another node. Direct
  // is safe until this exact node has an explicit routing selection.
  return null;
}

export interface BuiltUserSet {
  xray: Array<Record<string, unknown>>;
  ssh: Array<Record<string, unknown>>;
  zivpn: Array<Record<string, unknown>>;
  /** WireGuard / AmneziaWG peers. Never carries a private key. */
  wireguard?: Array<Record<string, unknown>>;
  /** Telegram MTProto proxy users (32-hex secret per account). */
  mtproto?: Array<Record<string, unknown>>;
  policy: unknown;
  /** How many accounts the builder looked at, so a legitimate "0 selected"
   *  can be told apart from "the fleet has no accounts". */
  considered?: number;
  /** Accounts whose scope allows THIS node (before protocol/password gates).
   *  Zero here means the emptiness comes from assignment, not from a gate. */
  scopedHere?: number;
  /** Usernames of accounts that are not assigned to ANY node. These are the
   *  ones an operator can adopt onto this node in one click. */
  unassigned?: string[];
}

/** Raised when the account list itself could not be read. Distinct from
 *  "there are genuinely zero accounts", which is a valid (and pushable) set. */
export class AccountSourceUnavailableError extends Error {
  constructor() {
    super("account source unavailable");
    this.name = "AccountSourceUnavailableError";
  }
}

/**
 * Read the fleet account list, trying every credential/route shape we have.
 *
 * A single shape is fragile: the caller's cookie can be rejected by the agent
 * (session bound to the panel, not to FastAPI), AGENT_URL can be missing in
 * the unit env, and the nginx `/api` shape only works from the panel origin.
 * Any one of those returned `null`, which surfaced as a blanket 502
 * "account source unavailable" on an ordinary push. Try them in order and
 * only fail when every one fails.
 */
async function readAgentAccounts(call: AgentCall): Promise<AgentAccount[]> {
  const base = (process.env['AGENT_URL'] || "").replace(/\/+$/, "");
  const token = internalAuthToken();
  const candidates: AgentCall[] = [call];
  if (base) {
    candidates.push({ origin: base, cookie: call.cookie, internalToken: token, apiPrefix: "" });
    candidates.push({ origin: base, cookie: "", internalToken: token, apiPrefix: "" });
  }
  const internal = internalAgentCall();
  candidates.push(internal);
  if (call.origin && call.origin !== internal.origin) {
    candidates.push({ origin: call.origin, cookie: call.cookie, internalToken: token, apiPrefix: "/api" });
  }

  const seen = new Set<string>();
  for (const [index, candidate] of candidates.entries()) {
    const key = `${candidate.origin}|${candidate.apiPrefix ?? "/api"}|${candidate.cookie ? "c" : ""}|${candidate.internalToken ? "t" : ""}`;
    if (seen.has(key) || (index > 0 && !candidate.origin)) continue;
    seen.add(key);
    const fetched = await agentRead<AgentAccount[]>(candidate, "/accounts", { forceRefresh: true });
    if (Array.isArray(fetched)) return fetched;
  }
  throw new AccountSourceUnavailableError();
}

/**
 * Compute the authoritative user payload for one node from durable state.
 * Usage is the FLEET-merged total (Bug C): every node enforces one shared
 * quota instead of only the traffic it personally observed.
 */
export async function buildNodeUserSet(
  node: SyncNodeRow,
  call: AgentCall = internalAgentCall(),
  freshOutbounds = false,
): Promise<BuiltUserSet> {
  // agentFetch returns null for BOTH "transport error" and "non-2xx". Coercing
  // that to [] pushed an EMPTY authoritative set to the node, which wipes every
  // client from its xray config — the node then reports no per-user stats
  // counters and real clients fail VLESS auth. A missing account source is an
  // error, never "zero users".
  const accounts = await readAgentAccounts(call);
  const scopes = readScopes();
  const { nodeCustomConfigs, accountConfigIndex, configIdsForNode } = await import("@/lib/node-configs.server");
  const customConfigs = nodeCustomConfigs(node);
  const configSelections = accountConfigIndex();
  const outScopes = readOutboundScopes();
  const fleetUsed = readFleetUsage(accounts as any[]);
  // An empty/absent protocol list on a node row (common right after a node is
  // added, before its first detail sync) used to mean "no protocol is allowed
  // here", silently zeroing the set. Nodes are created with all three managed
  // protocols, so fall back to that instead of to nothing.
  const protocols = node.protocols?.length ? node.protocols : ["ssh", "xray", "zivpn"];

  const xray: Array<Record<string, unknown>> = [];
  const ssh: Array<Record<string, unknown>> = [];
  const zivpn: Array<Record<string, unknown>> = [];
  const wireguard: Array<Record<string, unknown>> = [];
  const mtproto: Array<Record<string, unknown>> = [];

  const todayUtc = () => {
    const d = new Date();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  };

  const limitsOf = (a: AgentAccount) => ({
    ipLimit: Number(a.ipLimit ?? 0) || 0,
    speedUpKbps: Number(a.speedUpKbps ?? 0) || 0,
    speedDnKbps: Number(a.speedDnKbps ?? 0) || 0,
    quotaGb: Number(a.quotaGb ?? 0) || 0,
    dailyQuotaGb: Number(a.dailyQuotaGb ?? 0) || 0,
    usedBytes: Math.max(
      0,
      Number(fleetUsed[a.username] ?? fleetUsed[a.id] ?? a.usedBytes ?? 0) || 0,
    ),
    usageResetAt: a.lastResetAt ? Date.parse(String(a.lastResetAt)) || 0 : 0,
    dailyResetAt: todayUtc(),
    blockTorrent: !!a.blockTorrent,
    unlockAll: !!a.unlockAll,
    telegramId: String(a.telegramId ?? "").trim() || null,
    outboundId: outboundForNode(outScopes[a.id], node.id),
    bypassSiteBlocks: outScopes[a.id]?.siteExemptByNode?.[node.id] === true,
  });

  // Diagnostics for the "why is this set empty?" question. An empty set caused
  // by accounts that are not assigned to ANY node is an operator-fixable state
  // (one click adopts them here); an empty set with accounts scoped here is a
  // real gate/glitch. The two must never be reported the same way.
  let scopedHere = 0;
  const unassigned = new Set<string>();

  for (const a of Array.isArray(accounts) ? accounts : []) {
    const scope = scopeForAccount(scopes, a);
    if (!scope?.restricted || !scope.nodes?.length) unassigned.add(a.username);
    const inScope = scopeAllowsNode(scope, node);
    const cfgHere = configIdsForNode(a, customConfigs, configSelections, inScope);
    if (!inScope && !cfgHere.length) continue;
    scopedHere++;
    // Scope lists are mid-migration from label keys to uuid keys. An account
    // ticked for this node by uuid is just as explicit as one ticked by label;
    // treating only the label as explicit is what made an explicitly-assigned
    // account fall back to the node's (often stale) `protocols` list and get
    // filtered out, producing "0 accounts scoped to this node".
    const explicit = scopeExplicitlyPicksNode(scope, node as ScopeNodeRef);
    // local-01 is the panel host and its registry metadata can lag the services
    // actually installed by the panel installer. A stale protocols list must
    // not discard a selected/default-local SSH or ZiVPN account before the
    // local apply endpoint gets a chance to provision it.
    const localPanelNode = isLocalPanelNode(node);
    const status = String(a.status ?? "active").toLowerCase();
    const blockedReason = status === "active" || status === "trial" ? null : status;
    const base = {
      accountId: a.id,
      uuid: a.uuid,
      username: a.username,
      expiresAt: a.expiresAt,
      status,
      blockedReason,
    };

    if (a.protocol === "ssh") {
      if (!protocols.includes("ssh") && !explicit && !localPanelNode) continue;
      if (!explicit && !scopeAllowsProtocol(scope, node.id, "ssh")) continue;
      if (!a.password) continue;
      ssh.push({ ...base, protocol: "ssh", password: a.password, ...limitsOf(a) });
    } else if (a.protocol === "zivpn") {
      // ZIVPN is password-only and lives ONLY on the nodes the account is
      // explicitly assigned to — it never inherits a node from the node's
      // generic protocol list.
      if (!explicit) continue;
      if (!a.password) continue;
      // Xray-plane restrictions (IP limit, quota, daily quota, speed shaping)
      // do NOT apply to ZIVPN. Only assignment + expiry matter.
      zivpn.push({
        ...base,
        protocol: "zivpn",
        password: a.password,
        ipLimit: 0,
        speedUpKbps: 0,
        speedDnKbps: 0,
        quotaGb: 0,
        dailyQuotaGb: 0,
        usedBytes: 0,
        usageResetAt: 0,
        dailyResetAt: todayUtc(),
        blockTorrent: !!a.blockTorrent,
        unlockAll: !!a.unlockAll,
        telegramId: String(a.telegramId ?? "").trim() || null,
        outboundId: outboundForNode(outScopes[a.id], node.id),
      });

    } else if (a.protocol === "wireguard" || a.protocol === "amneziawg") {
      // Delivered like Xray (same scope rules, every limit applies). Nodes
      // that did not install the flavour simply ignore the peer. Only the
      // public key, the address slot and the flavour leave the panel.
      if (!explicit && !scopeAllowsProtocol(scope, node.id, "xray") &&
          !scopeAllowsProtocol(scope, node.id, "wireguard")) continue;
      const pub = String(a.wgPublicKey ?? "").trim();
      const wgIndex = Number(a.wgIndex ?? 0) || 0;
      if (!pub || wgIndex < 1) continue;
      wireguard.push({
        ...base,
        protocol: a.protocol,
        // "wg" -> plain WireGuard interface only, "awg" -> AmneziaWG only.
        kind: a.protocol === "amneziawg" ? "awg" : "wg",
        publicKey: pub,
        wgIndex,
        ...limitsOf(a),
      });
    } else if (a.protocol === "mtproto") {
      // Telegram proxy: same scope rules and limits as Xray. Nodes that did
      // not install the proxy ignore the entry. The secret is the credential.
      if (!explicit && !scopeAllowsProtocol(scope, node.id, "xray") &&
          !scopeAllowsProtocol(scope, node.id, "mtproto")) continue;
      const secret = String(a.password ?? "").trim().toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(secret)) continue;
      mtproto.push({ ...base, protocol: "mtproto", secret, ...limitsOf(a) });
    } else {
      // A named config on this node ticked for the account delivers it here
      // even when the account's node scope does not list the node.
      const wanted = explicit || cfgHere.length > 0;
      if (!protocols.includes("xray") && !wanted) continue;
      if (!wanted && !scopeAllowsProtocol(scope, node.id, "xray")) continue;
      xray.push({
        ...base,
        protocol: a.protocol,
        password: a.password,
        // Never ship an empty transport list: a node reads that as "every
        // managed transport" and silently widens the grant.
        transports: a.transports?.length ? a.transports : ["ws"],
        xhttpMode: a.xhttpMode ?? "auto",
        flow: a.protocol === "vless" ? String(a.flow ?? "") : "",
        configIds: cfgHere,
        ...limitsOf(a),
      });
    }
  }

  // Node policy (ports / DNS / blocklist / outbounds) is now resolved HERE,
  // in the panel process, from the agent API plus the mirrored per-node
  // override. It used to be computed in the admin's browser and only reused
  // from the last mirror — a second, tab-dependent source of truth. If the
  // resolve fails we keep the previous mirrored policy rather than wiping it.
  let policy: unknown = null;
  try {
    policy = await buildNodePolicyServer(node.id, call, freshOutbounds);
  } catch {
    policy = readNodeUserSet(node.id)?.users.policy ?? null;
  }
  const previousPolicy = !customConfigs.length ? readNodeUserSet(node.id)?.users.policy : null;
  if (customConfigs.length || (policy && typeof policy === "object" && "customConfigs" in policy) ||
      (previousPolicy && Object.hasOwn(previousPolicy, "customConfigs"))) {
    const selectedConfigs = new Set(xray.flatMap((account) => Array.isArray(account.configIds) ? account.configIds : []));
    policy = {
      ...((policy && typeof policy === "object" ? policy : {}) as Record<string, unknown>),
      customConfigs: customConfigs.filter((c) => c.enabled && (!c.fleetGlobal || c.directFrontend || selectedConfigs.has(c.id))),
    };
  }
  return {
    xray,
    ssh,
    zivpn,
    ...(wireguard.length ? { wireguard } : {}),
    ...(mtproto.length ? { mtproto } : {}),
    policy,
    considered: accounts.length,
    scopedHere,
    unassigned: [...unassigned],
  };
}

function panelOrigin(): string {
  const port = process.env.PORT || process.env.PANEL_PORT || "8080";
  return process.env.PANEL_ORIGIN || `http://127.0.0.1:${port}`;
}

/** The installer-owned local node never uses the remote pairing transport.
 * Normalize the label because older registry rows can retain casing or
 * whitespace from a manual edit. */
export function isLocalPanelNode(node: Pick<SyncNodeRow, "id" | "isMaster">): boolean {
  return node.isMaster === true || String(node.id ?? "").trim().toLowerCase() === "local-01";
}

/** Per-push overrides. */
export interface PushOptions {
  /** Allow an empty set to be applied (deliberate unassign / last account
   *  deleted). Off by default so a state glitch cannot clear a live node. */
  allowEmpty?: boolean;
  freshOutbounds?: boolean;
}

export interface PushResult {
  nodeId: string;
  ok: boolean;
  /** Saved to the panel's own mirror (the heartbeat fallback can deliver it). */
  mirrored: boolean;
  /** CONFIRMED live on the node. `mirrored` alone only means "saved on the
   *  panel" — the UI must never collapse the two into one "pushed: true". */
  applied?: boolean;
  /** Explicitly false when the panel mirror was saved but local apply failed. */
  appliedLocally?: boolean;
  detail: string;
  /** The node deliberately kept its last good set (wipe protection). Not the
   *  same as a transport/apply failure — retrying changes nothing. */
  held?: boolean;
  /** The hold is only caused by accounts with no node assignment at all, so
   *  the UI can offer "assign them to this node". */
  needsAssignment?: boolean;
  /** Usernames of accounts that are not assigned to any node. */
  unassigned?: string[];
  counts: { xray: number; ssh: number; zivpn: number; wireguard?: number; mtproto?: number };
}

/**
 * Push the authoritative set to one node, from the server. Always mirrors
 * first so the heartbeat fallback can deliver it even if the RPC fails.
 *
 * Every outcome is recorded in the server-durable applied store (see
 * node-applied-store.server.ts) so "how many accounts are actually pushed to
 * this node" is answerable by any admin, any tab and the worker — it used to
 * exist only in the localStorage of whichever browser triggered the push.
 */
/**
 * Per-node push queue. Pushes to the SAME node run one at a time so an older
 * build can never land after a newer one; while one runs, every further
 * request coalesces into ONE follow-up push (it rebuilds from current state,
 * so it already contains every queued assignment). Different nodes still run
 * in parallel, so bulk assignment stays fast.
 */
const nodeQueues = new Map<
  string,
  { running: Promise<PushResult>; next?: Promise<PushResult>; allowEmpty: boolean; freshOutbounds: boolean }
>();

export function pushUsersToNode(
  node: SyncNodeRow,
  call: AgentCall = internalAgentCall(),
  opts: PushOptions = {},
): Promise<PushResult> {
  const key = String(node.uuid || node.id || "").trim();
  const q = nodeQueues.get(key);
  if (!q) {
    const running = pushUsersToNodeNow(node, call, opts).finally(() => {
      const cur = nodeQueues.get(key);
      if (cur && cur.running === running && !cur.next) nodeQueues.delete(key);
    });
    nodeQueues.set(key, { running, allowEmpty: false, freshOutbounds: false });
    return running;
  }
  q.allowEmpty ||= !!opts.allowEmpty;
  q.freshOutbounds ||= !!opts.freshOutbounds;
  if (q.next) return q.next;
  const next = q.running
    .catch(() => undefined)
    .then(() => {
      const { allowEmpty, freshOutbounds } = q;
      q.allowEmpty = false;
      q.freshOutbounds = false;
      q.running = next;
      q.next = undefined;
      return pushUsersToNodeNow(node, call, { allowEmpty, freshOutbounds });
    })
    .finally(() => {
      const cur = nodeQueues.get(key);
      if (cur && cur.running === next && !cur.next) nodeQueues.delete(key);
    });
  q.next = next;
  return next;
}

async function pushUsersToNodeNow(
  node: SyncNodeRow,
  call: AgentCall,
  opts: PushOptions,
): Promise<PushResult> {
  const sink: { set?: BuiltUserSet } = {};
  const result = await pushUsersToNodeInner(node, call, opts, sink);
  try {
    recordNodeApplied(
      node.id,
      {
        ok: result.ok === true,
        // CONFIRMED only. `mirrored`/`ok` alone means "the panel saved it",
        // which is exactly the conflation that made pushed counts lie.
        applied: result.applied === true,
        mirrored: result.mirrored === true,
        held: result.held === true,
        detail: result.detail,
        counts: result.counts,
      },
      sink.set ? confirmedSetFrom(sink.set) : undefined,
    );
  } catch {
    /* never let bookkeeping fail a delivery */
  }
  return result;
}

/**
 * On a VPS the FastAPI agent answers node heartbeats and hands back ITS stored
 * set to any node whose revision differs. Without this mirror that store only
 * ever held an old (or empty) set, so every beat replaced what the push had
 * just installed — new WireGuard peers vanished within one beat — and a node
 * the panel cannot dial never received anything. Same set, same revision as
 * the RPC push, so a node that applied the push is simply confirmed.
 * Only runs when AGENT_URL names a separate agent (never back into this app).
 */
export async function mirrorUserSetToAgent(
  node: Pick<SyncNodeRow, "id" | "uuid">,
  set: BuiltUserSet,
  usersRev: string,
): Promise<boolean> {
  const base = (process.env["AGENT_URL"] || "").replace(/\/+$/, "");
  if (!base || !usersRev) return false;
  const call: AgentCall = { origin: base, cookie: "", internalToken: internalAuthToken(), apiPrefix: "" };
  const body = JSON.stringify({
    xray: set.xray, ssh: set.ssh, zivpn: set.zivpn,
    ...(set.wireguard?.length ? { wireguard: set.wireguard } : {}),
    ...(set.mtproto?.length ? { mtproto: set.mtproto } : {}),
    policy: (set as { policy?: unknown }).policy ?? null,
    usersRev,
  });
  const ids = [...new Set([node.id, node.uuid].map((v) => String(v ?? "").trim()).filter((v) =>
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v)))];
  let ok = false;
  for (const id of ids) {
    const res = await agentFetch<{ ok?: boolean }>(call, `/nodes/${encodeURIComponent(id)}/user-set`, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    ok = ok || res?.ok === true;
  }
  return ok;
}

/** The built set minus SSH accounts the node reported it could not create. */
export function withoutFailedAccounts(
  set: BuiltUserSet,
  failedSsh: readonly string[],
  other: {
    xray?: readonly string[]; zivpn?: readonly string[]; wireguard?: readonly string[];
    mtproto?: readonly string[];
  } = {},
): BuiltUserSet {
  const norm = (list?: readonly string[]) =>
    new Set((list ?? []).map((n) => String(n).trim().toLowerCase()).filter(Boolean));
  const drop = {
    xray: norm(other.xray), ssh: norm(failedSsh), zivpn: norm(other.zivpn),
    wireguard: norm(other.wireguard), mtproto: norm(other.mtproto),
  };
  const keep = (plane: "xray" | "ssh" | "zivpn" | "wireguard" | "mtproto") => {
    const list = set[plane] ?? [];
    return drop[plane].size
      ? list.filter((e) => !drop[plane].has(String(e.username ?? "").trim().toLowerCase()))
      : list;
  };
  const out: BuiltUserSet = { ...set, xray: keep("xray"), ssh: keep("ssh"), zivpn: keep("zivpn") };
  if (set.wireguard) out.wireguard = keep("wireguard");
  if (set.mtproto) out.mtproto = keep("mtproto");
  return out;
}

/** Flatten a built set into the usernames + account ids the applied store keeps. */
function confirmedSetFrom(set: BuiltUserSet): { users: AppliedUsers; accountIds: string[] } {
  const name = (e: Record<string, unknown>) => String(e.username ?? "").trim();
  const ids = new Set<string>();
  const wg = [...(set.wireguard ?? []), ...(set.mtproto ?? [])];
  for (const e of [...set.xray, ...set.ssh, ...set.zivpn, ...wg]) {
    const id = String(e.accountId ?? "").trim();
    const uuid = String(e.uuid ?? "").trim();
    if (id) ids.add(id);
    if (uuid) ids.add(uuid);
  }
  return {
    users: {
      // WireGuard and MTProto share the Xray username namespace (and badge plane).
      xray: [...set.xray, ...wg].map(name).filter(Boolean),
      ssh: set.ssh.map(name).filter(Boolean),
      zivpn: set.zivpn.map(name).filter(Boolean),
    },
    accountIds: [...ids],
  };
}

async function pushUsersToNodeInner(
  node: SyncNodeRow,
  call: AgentCall = internalAgentCall(),
  opts: PushOptions = {},
  sink: { set?: BuiltUserSet } = {},
): Promise<PushResult> {
  let set: BuiltUserSet;
  try {
    set = await buildNodeUserSet(node, call, opts.freshOutbounds);
    sink.set = set;
  } catch (e) {
    if (e instanceof AccountSourceUnavailableError) {
      // Fail loudly and change NOTHING: no mirror write, no users.apply. The
      // node keeps serving the last good set instead of being emptied because
      // the panel could not read its own account list.
      return {
        nodeId: node.id,
        ok: false,
        mirrored: false,
        applied: false,
        detail:
          "account source unavailable (agent /accounts did not answer) — refused to push an empty set",
        counts: { xray: 0, ssh: 0, zivpn: 0 },
      };
    }
    throw e;
  }
  const counts: PushResult["counts"] = {
    xray: set.xray.length, ssh: set.ssh.length, zivpn: set.zivpn.length,
    ...(set.wireguard?.length ? { wireguard: set.wireguard.length } : {}),
    ...(set.mtproto?.length ? { mtproto: set.mtproto.length } : {}),
  };

  // WIPE PROTECTION.
  //
  // `users.apply` is authoritative: whatever it carries becomes the node's
  // entire client list. So a set that collapses to zero does not "sync
  // nothing" — it DELETES every xray/ssh/zivpn user on that node, and the
  // clients then fail the handshake ("failed to read response version >
  // websocket: close 1000"). That is exactly what a routine node/account
  // update must never do by accident, and the causes are all recoverable
  // state glitches: the node row coming back `provisioned: false` after a
  // re-install (unscoped accounts are then refused), a scope table that lost
  // its rows, or an account re-key that orphans its scope entry.
  //
  // Refuse and keep the last good set. Emptying a node on purpose (removing
  // or unassigning the account) goes through pushUsersForAccount, which sets
  // allowEmpty and is still honoured.
  const previous = readNodeUserSet(node.id)?.users as Partial<BuiltUserSet> | undefined;
  const previousCount =
    (previous?.xray?.length ?? 0) + (previous?.ssh?.length ?? 0) + (previous?.zivpn?.length ?? 0) +
    (previous?.wireguard?.length ?? 0) + (previous?.mtproto?.length ?? 0);
  // A plane that held users and now builds zero is a lost-state symptom
  // (unready store, account list read as [], orphaned scope) — never a
  // routine sync. Only explicit account-level removals (allowEmpty) may
  // empty a plane.
  const planeWiped = (["xray", "ssh", "zivpn", "wireguard", "mtproto"] as const).some(
    (k) => (previous?.[k]?.length ?? 0) > 0 && (counts[k] ?? 0) === 0,
  );
  if (!opts.allowEmpty && previousCount > 0 && planeWiped) {
    // Two very different situations end up here, and reporting both as
    // "refused to wipe … push failed, will retry" is what left an operator
    // with a permanently red node and no next step:
    //
    //   • accounts exist but NONE of them is assigned to any node at all —
    //     an ordinary, one-click-fixable assignment gap,
    //   • accounts ARE scoped here yet the builder still dropped them — the
    //     genuine state glitch this guard was written for.
    //
    // Both keep the last good set. Only the wording and the suggested next
    // step differ.
    const unassigned = set.unassigned ?? [];
    const assignmentGap = (set.scopedHere ?? 0) === 0 && unassigned.length > 0;
    const who = unassigned.slice(0, 5).join(", ");
    return {
      nodeId: node.id,
      ok: false,
      mirrored: false,
      applied: false,
      held: true,
      needsAssignment: assignmentGap,
      unassigned,
      detail: assignmentGap
        ? `kept the last good set: ${unassigned.length} account(s) are not assigned to any node ` +
          `(${who}${unassigned.length > 5 ? ", …" : ""}). Assign them to this node to deliver them.`
        : `refused to wipe this node: the builder produced 0 users out of ${set.considered} accounts ` +
          `while the node currently holds ${previousCount} — kept the last good set. ` +
          `GET /api/nodes/${node.uuid || node.id}/scope-report explains each account ` +
          `(a node row with provisioned=false, or a lost account-scope entry, is the usual cause).`,
      counts,
    };
  }


  let usersRev = "";
  let mirrored = false;
  try {
    usersRev = writeNodeUserSet(node.id, set as never).rev;
    mirrored = true;
  } catch {
    /* memory-only environment — RPC below may still land */
  }
  if (usersRev) await mirrorUserSetToAgent(node, set, usersRev);

  // NEVER trust only the row handed to us: a push triggered right after a node
  // was added often carries a browser row whose panelDomain/ip is still empty.
  // With an empty host this function used to fall through to the LOCAL apply
  // path, so the accounts meant for the new box were created on the panel box
  // instead ("applied locally x1/s0/z0") and the new node stayed empty. Resolve
  // the address from the server registry first.
  const registryRow = findSyncNode(node.uuid || node.id) ?? findSyncNode(node.id);
  const host = (
    node.panelDomain ||
    node.ip ||
    registryRow?.panelDomain ||
    registryRow?.ip ||
    ""
  ).trim();
  // A newly-installed remote node commonly has no assigned accounts yet.
  // There is nothing to apply in that case: attempting an authoritative empty
  // RPC made provisioning show "Failed to Push" when the agent was still
  // settling after install, even though the desired user set was exactly
  // empty. Save the empty revision for the heartbeat path and report the node
  // ready. A later explicit account assignment performs the first real apply.
  const empty = !counts.xray && !counts.ssh && !counts.zivpn && !counts.wireguard && !counts.mtproto;
  if (empty && previousCount === 0 && !opts.allowEmpty &&
      !(set.policy && typeof set.policy === "object" && "customConfigs" in set.policy)) {
    return {
      nodeId: node.id,
      ok: true,
      mirrored,
      applied: true,
      detail: (set.considered ?? 0) > 0
        ? `no accounts assigned to this node (0 of ${set.considered} considered)`
        : "no accounts exist yet; node is ready for assignments",
      counts,
    };
  }
  // `local-01` IS the panel box (the installer registers the panel's own agent
  // under that id, usually with isMaster=false). Sending it down the remote
  // node-rpc path required a handshake/pin that the panel box never performs,
  // so every push to it parked at "queued for first heartbeat (node not paired
  // yet)" and SSH accounts were never created locally. Apply locally instead.
  const isPanelBox = isLocalPanelNode(node);
  // A REMOTE node with no resolvable address must never be applied locally —
  // that silently provisioned the accounts on the panel box. Say what is
  // missing instead; the set stays mirrored for the heartbeat path.
  if (!isPanelBox && !host) {
    return {
      nodeId: node.id,
      ok: mirrored,
      mirrored,
      applied: false,
      appliedLocally: false,
      detail:
        "this node has no panel domain or IP in the registry yet — nothing was applied here " +
        "(the accounts were NOT created on the panel box). Press Sync fleet, or set the node's " +
        "panel domain / IP, then push again.",
      counts,
    };
  }
  if (isPanelBox) {


    // The master node is the panel box itself: there is no remote agent to
    // RPC, so the set is applied through the local agent endpoint. This used
    // to be done from the browser only, which meant a worker-initiated push
    // silently skipped the local node.
    // The admin-tab call targets the public origin, which (behind a /dash base
    // path or with AGENT_URL missing from the panel env) lands on the TS app
    // where /api/nodes/local/apply does not exist -> 404 -> null ->
    // "local apply failed" with no reason. Try every route to the local agent
    // and keep the real failure reason.
    type LocalApply = {
      ok?: boolean;
      queued?: boolean;
      error?: string;
      errors?: string[];
      detail?: string;
      failed?: { xray?: string[]; ssh?: string[]; zivpn?: string[]; wireguard?: string[]; mtproto?: string[] };
    };
    let applied: LocalApply | null = null;
    const tried: string[] = [];
    const token = internalAuthToken();
    const candidates: { url: string; headers: Record<string, string> }[] = [];
    const seen = new Set<string>();
    const add = (url: string, headers: Record<string, string>) => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      candidates.push({ url, headers });
    };
    const internal = internalAgentCall();
    add(`${call.origin}${call.apiPrefix ?? "/api"}/nodes/local/apply`, {
      ...(call.cookie ? { cookie: call.cookie } : {}),
      ...(call.internalToken || token ? { "x-internal-token": call.internalToken || token } : {}),
    });
    add(`${internal.origin}${internal.apiPrefix ?? "/api"}/nodes/local/apply`, { "x-internal-token": token });
    const port = process.env.PANEL_PORT || "8443";
    add(`http://127.0.0.1:${port}/nodes/local/apply`, { "x-internal-token": token });
    add(`http://127.0.0.1:8443/nodes/local/apply`, { "x-internal-token": token });
    try {
      applied = await agentFetch<LocalApply>(call, "/nodes/local/apply", {
        method: "POST",
        body: JSON.stringify({ ...set, usersRev }),
      });
    } catch { applied = null; }
    if (!applied) tried.push("panel route: no answer");
    for (const c of applied ? [] : candidates) {
      try {
        const res = await fetch(c.url, {
          method: "POST",
          headers: { "content-type": "application/json", ...c.headers },
          body: JSON.stringify({ ...set, usersRev }),
          signal: AbortSignal.timeout(120_000),
        });
        const text = await res.text();
        let body: LocalApply | null = null;
        try { body = text ? (JSON.parse(text) as LocalApply) : null; } catch { body = null; }
        if (res.ok && body) { applied = body; break; }
        tried.push(`HTTP ${res.status}${body?.detail ? ` ${body.detail}` : ""}`);
      } catch (error) {
        tried.push(error instanceof Error ? error.message : String(error));
      }
    }
    const thrown = applied ? "" : `local agent unreachable (${tried.join(" | ") || "no route"})`;
    const localErr = thrown || (applied?.errors?.length ? applied.errors.join("; ") : applied?.error || "");
    if (applied?.queued) {
      return { nodeId: node.id, ok: true, mirrored, applied: false, detail: "Queued for the local node's next heartbeat", counts };
    }
    if (applied && applied.ok !== false && !localErr) {
      return {
        nodeId: node.id,
        ok: true,
        mirrored,
        applied: true,
        detail: `applied locally x${counts.xray}/s${counts.ssh}/z${counts.zivpn}`,
        counts,
      };
    }
    // Per-account failures: the panel box confirmed every other account, so
    // record exactly that instead of leaving the whole set unconfirmed.
    const lf = applied?.failed ?? {};
    const failedTotal = (lf.xray?.length ?? 0) + (lf.ssh?.length ?? 0) + (lf.zivpn?.length ?? 0) +
      (lf.wireguard?.length ?? 0) + (lf.mtproto?.length ?? 0);
    if (applied && !thrown && failedTotal > 0) {
      sink.set = withoutFailedAccounts(set, lf.ssh ?? [], {
        xray: lf.xray, zivpn: lf.zivpn, wireguard: lf.wireguard, mtproto: lf.mtproto,
      });
      return {
        nodeId: node.id,
        ok: false,
        mirrored,
        applied: true,
        detail: `applied locally except ${failedTotal} account(s): ${localErr}`,
        counts,
      };
    }
    const detail = localErr || "local apply failed";
    return {
      nodeId: node.id,
      ok: false,
      mirrored,
      appliedLocally: false,
      detail: mirrored ? `saved for heartbeat, but local apply failed: ${detail}` : detail,
      counts,
    };
  }

  // Pairing is NOT decided here any more. The pin table is per-process, and
  // pushes run in the worker while heartbeats/handshakes land in the web
  // process, so a perfectly paired node looked unpaired to this code and got
  // wedged in "queued for first heartbeat" forever — no RPC was ever attempted.
  // node-rpc owns the authoritative pin (and its own resolver), so we always
  // try the call and only report "not paired" when IT says so.


  try {
    const res = await fetch(`${panelOrigin()}/api/public/node-rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-token": internalAuthToken(),
      },
      body: JSON.stringify({
        nodeId: node.id,
        host,
        fallbackHost: node.ip || undefined,
        port: Number(node.agentPort) || 8443,
        bearer: getNodeBearer(node.id) || undefined,
        method: "users.apply",
        payload: { ...set, usersRev },
        timeoutMs: 60_000,
      }),
      signal: AbortSignal.timeout(70_000),
    });
    const j = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      node?: {
        errors?: string[];
        error?: string;
        acked?: boolean;
        failed?: {
          ssh?: string[]; zivpn?: string[]; xray?: string[];
          wireguard?: string[]; mtproto?: string[];
        };
      };
    };
    // Node 2.33.2+ acknowledges a revision even when individual SSH/ZiVPN
    // accounts could not be created, and lists those accounts in `failed`.
    // Confirm every other account; only the listed ones stay undelivered (the
    // node retries). Whole-plane failures are reported separately in `errors`.
    const failedPlanes = j.node?.failed ?? {};
    const failedNames = (plane: keyof typeof failedPlanes) =>
      (failedPlanes[plane] ?? []).map((n) => String(n ?? "").trim()).filter(Boolean);
    const failedSsh = failedNames("ssh");
    const failedZivpn = failedNames("zivpn");
    const failedOther = failedNames("xray").length + failedNames("wireguard").length +
      failedNames("mtproto").length;
    const failedTotal = failedSsh.length + failedZivpn.length + failedOther;
    if (j.node?.acked === true && !(j.node.errors?.length) && failedTotal > 0) {
      sink.set = withoutFailedAccounts(set, failedSsh, {
        xray: failedNames("xray"),
        zivpn: failedZivpn,
        wireguard: failedNames("wireguard"),
        mtproto: failedNames("mtproto"),
      });
      const parts: string[] = [];
      if (failedSsh.length) parts.push(`${failedSsh.length} SSH account(s): ${failedSsh.join(", ")}`);
      if (failedZivpn.length) parts.push(`${failedZivpn.length} ZiVPN account(s): ${failedZivpn.join(", ")}`);
      if (failedOther) parts.push(`${failedOther} other account(s)`);
      return {
        nodeId: node.id,
        ok: false,
        mirrored,
        applied: true,
        detail: `synced except ${parts.join("; ")} the node could not create`,
        counts,
      };
    }
    const nodeErr = j.node?.errors?.length ? j.node.errors.join("; ") : j.node?.error || "";
    if (nodeErr) return { nodeId: node.id, ok: false, mirrored, detail: nodeErr, counts };
    if (!res.ok || !j.ok) {
      // Only the RPC process can truthfully say "not paired": keep the old,
      // friendlier wording for that one case.
      if (res.status === 409 && /not paired/i.test(j.error ?? "")) {
        return {
          nodeId: node.id,
          ok: mirrored,
          mirrored,
          detail: mirrored
            ? "saved — the node picks this up on its next heartbeat (a few seconds)"
            : "node not paired — waiting for handshake",
          counts,
        };
      }
      const detail = j.error || `HTTP ${res.status}`;
      return {
        nodeId: node.id,
        ok: mirrored,
        mirrored,
        detail: mirrored ? `saved for heartbeat (${detail})` : detail,
        counts,
      };
    }
    // "synced x0/s0/z0" on its own is unreadable: it looks identical whether
    // the fleet has no accounts at all or every account was filtered out by
    // scope/protocol. Say which one happened — that distinction is the whole
    // difference between "expected" and "the node will fail every handshake".
    const why = !empty
      ? ""
      : (set.considered ?? 0) > 0
        ? ` — 0 of ${set.considered} accounts are scoped to this node (check the account's assigned nodes and the node's enabled protocols; GET /api/nodes/${node.uuid || node.id}/scope-report explains each one)`
        : " — the panel's account list is empty (no accounts exist to push)";

    return {
      nodeId: node.id,
      ok: true,
      mirrored,
      applied: true,
      detail: `synced x${counts.xray}/s${counts.ssh}/z${counts.zivpn}${why}`,
      counts,
    };
  } catch (e) {
    const detail = (e as Error).message || "network error";
    return {
      nodeId: node.id,
      ok: false,
      mirrored,
      appliedLocally: false,
      detail: mirrored ? `saved for heartbeat, but local apply failed: ${detail}` : detail,
      counts,
    };
  }
}

/** Push to every known node. Used by the 24/7 automation worker. */
export async function pushUsersToAllNodes(call: AgentCall = internalAgentCall()): Promise<PushResult[]> {
  return pushUsersToNodes(readSyncNodes(), call);
}

/** Fan a user push out to many nodes AT ONCE.
 *
 *  Sequential pushes cost O(nodes x latency) — 50 nodes x ~1s is a 50s sync
 *  that the caller usually times out of. Each push is independent, so they run
 *  concurrently and one unreachable node can no longer delay (or fail) the
 *  rest: it comes back as its own failed PushResult. */
async function pushUsersToNodes(
  nodes: SyncNodeRow[],
  call: AgentCall,
  opts: PushOptions = {},
): Promise<PushResult[]> {
  return mapNodesParallel(nodes, (n) => pushUsersToNode(n, call, opts), {
    // Slightly above pushUsersToNode's own 70s node-rpc budget so this guard
    // only fires when a push hangs beyond its internal deadline.
    timeoutMs: 75_000,
    label: "users.apply",
    fallback: (n, reason) => ({
      nodeId: n.id,
      ok: false,
      mirrored: false,
      detail: (reason as Error)?.message || "push failed",
      counts: { xray: 0, ssh: 0, zivpn: 0 },
    }),
  });
}

/**
 * Push to every node an account is (or was) assigned to. A suspension must
 * reach nodes the account has since been unscoped from too. An account without
 * an explicit assignment has no delivery targets: every account must be bound
 * to at least one node before it can be provisioned.
 */
export async function pushUsersForAccount(
  accountId: string,
  call: AgentCall = internalAgentCall(),
  scopeOverride?: Scope,
): Promise<PushResult[]> {
  // This endpoint runs immediately after POST /accounts. Force the first read
  // past agentRead's short coalescing cache: a cached pre-create list builds a
  // perfectly valid but stale user set, making automatic delivery omit the new
  // account while a manual push a few seconds later succeeds. The fresh result
  // is put back into the cache and shared by every parallel node builder.
  const fetched = await readAgentAccounts(call);
  const key = String(accountId ?? "").trim();
  const account = fetched.find((a) =>
    [a.accountUuid, a.uuid, a.id].some((value) => String(value ?? "").trim() === key),
  );
  if (scopeOverride?.restricted && Array.isArray(scopeOverride.nodes)) {
    const scopes = readScopes();
    const aliases = [key, account?.id, account?.accountUuid, account?.uuid]
      .map((value) => String(value ?? "").trim())
      .filter(Boolean);
    // A browser tab that has not hydrated its scope map (or only knows one
    // alias) can post an empty list. Never let that stale snapshot overwrite a
    // real non-empty assignment stored under any alias of this account.
    const loweredAliases = new Set(aliases.map((a) => a.toLowerCase()));
    const existingNonEmpty = Object.entries(scopes).some(([scopeKey, scope]) =>
      loweredAliases.has(scopeKey.trim().toLowerCase()) &&
      !!scope?.restricted && Array.isArray(scope.nodes) && scope.nodes.length > 0,
    );
    if (scopeOverride.nodes.length > 0 || !existingNonEmpty) {
      for (const alias of new Set(aliases)) scopes[alias] = scopeOverride;
      kvPut(SCOPES_KEY, scopes);
    }
  }
  const scope = account
    ? scopeForAccount(readScopes(), account)
    : readScopes()[key];
  const nodes = readSyncNodes();
  // Same matcher as buildNodeUserSet(): id OR uuid. Filtering on `n.id` alone
  // here is what made an account ticked by uuid select zero push targets while
  // the account page happily listed the node as assigned.
  const { assignedConfigsOnNode } = await import("@/lib/node-configs.server");
  const targets = nodes.filter((n) =>
    (scope?.restricted && scopeAllowsNode(scope, n)) ||
    (account && assignedConfigsOnNode(account, n).length > 0),
  );
  // A ticked node that matches NO registry row produced no target and no
  // result, so the caller saw only the nodes that did resolve (in practice
  // just the local one) and reported success. Silence is the bug: report the
  // unresolved assignment as its own failed push so the admin is told which
  // node did not receive the account and why. The matcher stays the single
  // source of truth — a name is only "unresolved" when no row it allows exists.
  const unresolved = (scope?.restricted ? (scope.nodes ?? []) : [])
    .map((name) => String(name ?? "").trim())
    .filter(Boolean)
    .filter((name) => !targets.some((n) => scopeAllowsNode({ restricted: true, nodes: [name] }, n)));
  const missing: PushResult[] = [...new Set(unresolved)].map((name) => ({
    nodeId: name,
    ok: false,
    mirrored: false,
    applied: false,
    detail:
      `node "${name}" is assigned to this account but is not in the panel's node registry ` +
      `— it was never registered, was renamed, or was deleted. Re-add the node (or re-pick it ` +
      `on the account) so the account can be delivered there.`,
    counts: { xray: 0, ssh: 0, zivpn: 0 },
  }));
  // Explicit, account-scoped intent: if this leaves a node with no users
  // (last account removed or unassigned) that IS the requested outcome.
  const pushed = await pushUsersToNodes(targets, call, { allowEmpty: true });
  return [...pushed, ...missing];
}

/** Per-account verdict for the scope diagnostics endpoint. */
export interface ScopeVerdict {
  accountId: string;
  username: string;
  protocol: string;
  bucket: "xray" | "ssh" | "zivpn" | "wireguard" | "mtproto";
  included: boolean;
  /** Why the account was dropped, "" when it was included. */
  reason: string;
  explicit: boolean;
  restricted: boolean;
  scopeNodes: string[];
}

export interface ScopeReport {
  node: { id: string; uuid?: string; protocols: string[]; protocolsFallback: boolean };
  considered: number;
  counts: { xray: number; ssh: number; zivpn: number; wireguard: number; mtproto: number };
  verdicts: ScopeVerdict[];
}

/**
 * Explain, account by account, why buildNodeUserSet() would (or would not)
 * ship it to this node. Read-only: it re-uses the SAME shared matcher and the
 * same protocol gates, so it can never disagree with the real builder.
 *
 * This exists because "synced x0/s0/z0" is an unactionable answer: an operator
 * needs to know whether the account is unscoped, ticked for a different node,
 * blocked by the node's protocols list, or just missing a password.
 */
export async function explainNodeUserSet(
  node: SyncNodeRow,
  call: AgentCall = internalAgentCall(),
): Promise<ScopeReport> {
  const fetched = await readAgentAccounts(call);
  const scopes = readScopes();
  const protocolsFallback = !node.protocols?.length;
  const protocols = protocolsFallback ? ["ssh", "xray", "zivpn"] : node.protocols!;
  const counts = { xray: 0, ssh: 0, zivpn: 0, wireguard: 0, mtproto: 0 };
  const verdicts: ScopeVerdict[] = [];
  const { assignedConfigsOnNode } = await import("@/lib/node-configs.server");

  for (const a of fetched) {
    const scope = scopeForAccount(scopes, a);
    const explicit = scopeExplicitlyPicksNode(scope, node as ScopeNodeRef) || assignedConfigsOnNode(a, node).length > 0;
    const bucket: ScopeVerdict["bucket"] =
      a.protocol === "ssh" ? "ssh" : a.protocol === "zivpn" ? "zivpn"
        : a.protocol === "wireguard" || a.protocol === "amneziawg" ? "wireguard"
        : a.protocol === "mtproto" ? "mtproto" : "xray";
    const v: ScopeVerdict = {
      accountId: a.id,
      username: a.username,
      protocol: a.protocol,
      bucket,
      included: false,
      reason: "",
      explicit,
      restricted: !!scope?.restricted,
      scopeNodes: scope?.nodes ?? [],
    };
    if (!scopeAllowsNode(scope, node) && !explicit) {
      v.reason = scope?.restricted
        ? `restricted to [${(scope.nodes ?? []).join(", ") || "nothing"}] — this node is ${node.id}/${node.uuid ?? "no-uuid"}`
        : "account has no assigned node";
    } else if (bucket !== "wireguard" && bucket !== "mtproto" && !protocols.includes(bucket) && !explicit) {
      v.reason = `node protocols [${protocols.join(", ")}] do not include ${bucket}`;
    } else if (!explicit && !scopeAllowsProtocol(scope, node.id, bucket) &&
               !((bucket === "wireguard" || bucket === "mtproto") && scopeAllowsProtocol(scope, node.id, "xray"))) {
      v.reason = `account scope disables ${bucket} on this node`;
    } else if (bucket === "wireguard" && (!a.wgPublicKey || !(Number(a.wgIndex) > 0))) {
      v.reason = "wireguard account has no key yet (open it once in the panel)";
    } else if (bucket === "mtproto" && !/^[0-9a-f]{32}$/i.test(String(a.password ?? ""))) {
      v.reason = "telegram proxy account has no valid secret";
    } else if (bucket !== "xray" && bucket !== "wireguard" && !a.password) {
      v.reason = `${bucket} account has no password`;
    } else {
      v.included = true;
      counts[bucket] += 1;
    }
    verdicts.push(v);
  }

  return {
    node: { id: node.id, uuid: node.uuid, protocols, protocolsFallback },
    considered: fetched.length,
    counts,
    verdicts,
  };
}

/**
 * Adopt every account that is not assigned to ANY node onto this node.
 *
 * This is the operator's escape hatch from the state the wipe guard reports as
 * `needsAssignment`: accounts exist (often created before the node was added,
 * or with a scope entry that never reached the panel because the browser write
 * failed) but nothing is scoped anywhere, so the node can only ever keep its
 * stale set. Writing the scope server-side removes the browser from the path
 * entirely — the panel KV is the source of truth the builder reads.
 *
 * Accounts that already name at least one node are left alone: this never
 * widens an existing assignment.
 */
export async function adoptUnassignedAccounts(
  node: SyncNodeRow,
  call: AgentCall = internalAgentCall(),
): Promise<{ assigned: string[] }> {
  const accounts = await readAgentAccounts(call);
  const scopes = readScopes();
  const target = String(node.uuid || node.id).trim();
  const assigned: string[] = [];

  for (const a of accounts) {
    const scope = scopeForAccount(scopes, a);
    if (scope?.restricted && scope.nodes?.length) continue;
    const next: Scope = {
      ...(scope ?? {}),
      restricted: true,
      nodes: [target],
    };
    for (const alias of [a.id, a.accountUuid, a.uuid]) {
      const key = String(alias ?? "").trim();
      if (key) scopes[key] = next;
    }
    assigned.push(a.username);
  }

  if (assigned.length) {
    kvPut(SCOPES_KEY, scopes);
    // The node row must also be marked provisioned: an auto-discovered node
    // that never went through the browser assignment flow keeps
    // provisioned=false, which is one of the documented causes of an empty set.
    if (node.provisioned !== true) upsertSyncNode({ ...node, provisioned: true });
  }
  return { assigned: [...new Set(assigned)] };
}
