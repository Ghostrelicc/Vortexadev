// Per-account scope. Two-step model:
//   1) pick protocols (+ Xray transports) the user gets — GLOBAL selection
//   2) pick which nodes to advertise them on
// Same protocol/transport set applies across every selected node. The old
// per-node overrides still exist for backwards compat but the new UI does
// not write them.
//
// The `nodes` array is overloaded with two very different meanings and they
// MUST be distinguishable:
//
//   1. Admin never touched the node picker for this account         -> no nodes
//   2. Admin picked a specific list, and every node they picked has
//      since been deleted (leaving nodes: [] as a residue)           -> "0 nodes"
//
// The `restricted` flag is retained for backwards compatibility. Both an
// absent/false flag and an explicitly empty selection deny delivery; only a
// true flag with ids in `nodes` allows delivery:
//   restricted: false / undefined -> case (1), allow no nodes
//   restricted: true              -> case (2), only allow the ids in `nodes`
//                                    (which may be empty, i.e. currently
//                                    unusable until the admin picks new ones)
import type { NodeProtocol, XrayTransport } from "@/lib/nodes-store";
import { retainEarningsHistory } from "@/lib/node-earnings";
import {
  findScopeEntry,
  scopeAccountKeys,
  scopeAllowsNodeRef,
  scopeListMatchesNode,
  type ScopeAccountRef,
  type ScopeNodeRef,
} from "@/lib/account-scope-match";

export { scopeAccountKeys, scopeListMatchesNode, scopeExplicitlyPicksNode, scopeAllowsNodeRef } from "@/lib/account-scope-match";
export type { ScopeAccountRef, ScopeNodeRef, ScopeLike } from "@/lib/account-scope-match";

export interface AccountNodeScope {
  accountId: string;
  /**
   * List of node ids this account is allowed on. Semantics depend on
   * `restricted`:
   *  - `restricted` falsy: this list is ignored and no node is allowed.
   *  - `restricted` true: only these ids are allowed; an empty array means
   *    "explicitly zero nodes" (the admin's restriction outlived its
   *    targets), NOT "all nodes".
   */
  nodes: string[];
  earningsNodeHistory?: string[];
  /**
   * True once the admin has ever committed a specific `nodes` selection for
   * this account. Once set, node-purge filtering an id out never clears it,
   * so an account restricted to node A that later has A deleted stays
   * `{ restricted: true, nodes: [] }` rather than reverting to unrestricted.
   */
  restricted?: boolean;
  /** Global protocols allowed for this user. Empty/undefined = all. */
  protocols?: NodeProtocol[];
  /** Global Xray transports allowed for this user. Empty/undefined = all. */
  transports?: XrayTransport[];
  /** Per-node hidden Xray transports. User still exists on the node, but
   *  these config strings are not advertised for that node. */
  hiddenByNode?: Record<string, XrayTransport[]>;
  /** Legacy per-node overrides — no longer written by the UI. */
  protoByNode: Record<string, NodeProtocol[]>;
  transportsByNode?: Record<string, XrayTransport[]>;
}

const KEY = "grvpn.accountNodeScope.v1";
const MIGRATION_KEY = "grvpn.accountNodeScope.migratedRestricted.v1";

function normalizeAccountKey(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function findScopeKey(all: Record<string, AccountNodeScope>, accountId: string): string | undefined {
  const wanted = normalizeAccountKey(accountId);
  return Object.hasOwn(all, wanted) ? wanted : Object.keys(all).find((key) => normalizeAccountKey(key) === wanted);
}

// Bug 6 fix: per-account scopes used to live only in localStorage — see the
// long note in nodes-store.ts. Same treatment here: hydrate from the server
// on module load, mirror every write. The `restricted` flag semantics are
// preserved verbatim; the server just holds the same JSON blob durably.
let __serverHydrated = false;
let __hydrateAt = 0;
let __hydrateAttempts = 0;
const REHYDRATE_MS = 30_000;
/** Fired whenever the local scope map changes (server hydration or a write). */
export const SCOPES_CHANGED = "grvpn:account-scopes";
let scopeWriteRevision = 0;
let hydrationRevision = 0;
const unconfirmedScopes = new Map<string, AccountNodeScope | null>();

function notifyScopes(): void {
  if (typeof window === "undefined") return;
  try { window.dispatchEvent(new CustomEvent(SCOPES_CHANGED)); } catch { /* older browsers */ }
}

/** True once the panel's durable scope map has been read at least once. */
export function scopesHydrated(): boolean {
  return __serverHydrated;
}

/** Subscribe to scope changes (hydration or local write). Returns unsubscribe. */
export function onScopesChanged(fn: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  if (typeof window.addEventListener !== "function") return () => {};
  window.addEventListener(SCOPES_CHANGED, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(SCOPES_CHANGED, fn);
    window.removeEventListener("storage", fn);
  };
}

/**
 * Pull the panel's durable scope map into this tab.
 *
 * THE "second browser shows no accounts on the node" BUG: this ran exactly
 * once, silently, and never told anyone it finished. A fresh browser rendered
 * the nodes page from an empty localStorage map — "0 assigned", no account
 * chips — and nothing re-rendered when the real map arrived a moment later.
 * Now it retries while the panel is unreachable, refreshes on focus / on an
 * interval, and fires SCOPES_CHANGED so every screen recomputes.
 */
function hydrateFromServer(force = false): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (__serverHydrated && !force && Date.now() - __hydrateAt < REHYDRATE_MS) {
    return Promise.resolve();
  }
  __hydrateAt = Date.now();
  const requestRevision = ++hydrationRevision;
  const writeRevision = scopeWriteRevision;
  return (async () => {
    try {
      const { kvGetStatus } = await import("./panel-kv");
      const remote = await kvGetStatus<Record<string, AccountNodeScope>>("accountScopes.v1");
      // A read that never reached the panel used to look exactly like "the
      // panel has no scopes", and the tab then uploaded its own snapshot over
      // the real one — which is how every other account lost its node
      // assignment. An unreachable panel changes nothing here.
      if (!remote.reachable) {
        __hydrateAttempts++;
        if (!__serverHydrated && __hydrateAttempts < 12) {
          window.setTimeout(
            () => void hydrateFromServer(true),
            Math.min(30_000, 1_000 * __hydrateAttempts),
          );
        }
        return;
      }
      if (requestRevision !== hydrationRevision || writeRevision !== scopeWriteRevision || __pending) return;
      const firstHydration = !__serverHydrated;
      __serverHydrated = true;
      const value = remote.value;
      const local = readRaw();
      const merged: Record<string, AccountNodeScope> = value && typeof value === "object" && !Array.isArray(value)
        ? { ...value }
        : { ...local };
      for (const [id, scope] of unconfirmedScopes) {
        if (scope) merged[id] = scope;
        else delete merged[id];
      }
      const next = JSON.stringify(merged);
      try { window.localStorage.setItem(KEY, next); } catch { /* quota */ }
      if (firstHydration || JSON.stringify(local) !== next) notifyScopes();
    } catch { /* preview / unauth — keep local */ }
  })();
}

/** Force a fresh read of the panel's scope map. */
export function refreshScopesFromServer(): Promise<void> {
  return hydrateFromServer(true);
}

// Guarded: unit tests stub a partial `window`, and a hard call on a missing
// addEventListener would take the whole module (and every importer) down.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  try {
    void hydrateFromServer(true);
    window.addEventListener("focus", () => void hydrateFromServer());
    window.addEventListener("pageshow", () => void hydrateFromServer());
    window.setInterval(() => void hydrateFromServer(), REHYDRATE_MS);
  } catch {
    /* non-browser host object */
  }
}


/** Internal read. Does NOT run the restricted-flag migration — call
 *  `readAndMigrate` at every read-site that returns a scope to consumers. */
function readRaw(): Record<string, AccountNodeScope> {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch { return {}; }
}

// ── Authoritative persistence ───────────────────────────────────────────────
//
// The scope used to be mirrored to the panel fire-and-forget, and the account
// flow pushed to the nodes immediately afterwards. The server read
// `panel:kv:accountScopes.v1` while the PUT was still in flight and computed
// "0 accounts scoped to this node".
//
let __pending = 0;
let __chain: Promise<boolean> = Promise.resolve(true);
const SCOPE_WRITE_ATTEMPTS = 3;

/** How many scope writes have not yet been confirmed by the server. */
export function scopePersistPending(): number {
  return __pending;
}

/** Resolves once every in-flight scope write has been confirmed. */
export function whenScopesPersisted(): Promise<boolean> {
  return __chain;
}

function write(
  v: Record<string, AccountNodeScope>,
  removed: string[] = [],
): Promise<boolean> {
  const before = readRaw();
  const changed: Record<string, AccountNodeScope> = {};
  for (const [k, val] of Object.entries(v)) {
    if (JSON.stringify(before[k]) !== JSON.stringify(val)) changed[k] = val;
  }
  const vanished = Object.keys(before).filter((k) => !(k in v));
  if (typeof window === "undefined") return Promise.resolve(false);
  const drop = [...removed.map((k) => normalizeAccountKey(k)).filter(Boolean), ...vanished];
  for (const key of drop) unconfirmedScopes.set(key, null);
  for (const [key, value] of Object.entries(changed)) unconfirmedScopes.set(key, value);
  __pending++;
  scopeWriteRevision++;
  try { window.localStorage.setItem(KEY, JSON.stringify(v)); } catch {}
  notifyScopes();
  const run = async (): Promise<boolean> => {
    const attempted = new Map(unconfirmedScopes);
    try {
      if (!attempted.size) return true;
      const { kvPatch } = await import("./panel-kv");
      const patch: Record<string, AccountNodeScope> = {};
      const removals: string[] = [];
      for (const [key, value] of attempted) {
        if (value) patch[key] = value;
        else removals.push(key);
      }
      for (let attempt = 0; attempt < SCOPE_WRITE_ATTEMPTS; attempt++) {
        const merged = await kvPatch<Record<string, AccountNodeScope>>("accountScopes.v1", patch, removals);
        if (!merged) continue;
        for (const [key, value] of attempted) {
          if (unconfirmedScopes.get(key) === value) unconfirmedScopes.delete(key);
        }
        const next = { ...merged };
        for (const [key, value] of unconfirmedScopes) {
          if (value) next[key] = value;
          else delete next[key];
        }
        try { window.localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* quota */ }
        notifyScopes();
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      __pending--;
    }
  };
  __chain = __chain.then(run, run);
  return __chain;
}


/**
 * One-time migration. Existing installs stored scopes without the
 * `restricted` flag; every non-empty `nodes` list on such a scope was a
 * deliberate admin restriction and must survive this change.
 *
 *   nodes.length > 0, restricted undefined  -> restricted = true   (preserve intent)
 *   nodes.length === 0, restricted undefined -> stay undefined     (genuine default)
 *
 * We mark it done in a separate localStorage key so we neither repeat the
 * scan on every read nor mis-migrate scopes the admin has since edited.
 */
function migrate(all: Record<string, AccountNodeScope>): Record<string, AccountNodeScope> {
  if (typeof window === "undefined") return all;
  try { if (window.localStorage.getItem(MIGRATION_KEY)) return all; } catch { return all; }
  let touched = false;
  for (const key of Object.keys(all)) {
    const s = all[key];
    if (!s || typeof s !== "object") continue;
    if (s.restricted === undefined && Array.isArray(s.nodes) && s.nodes.length > 0) {
      s.restricted = true;
      touched = true;
    }
  }
  try {
    if (touched) write(all);
    window.localStorage.setItem(MIGRATION_KEY, "1");
  } catch { /* ignore */ }
  return all;
}

function readAndMigrate(): Record<string, AccountNodeScope> {
  return migrate(readRaw());
}

export function getScope(accountOrId: string | ScopeAccountRef): AccountNodeScope {
  const all = readAndMigrate();
  // Decisions use every identity the account is known by — the UUID, its
  // credential UUID and the protocol-row id are aliases of the same account.
  const hit = findScopeEntry(all, accountOrId);
  const defaults = typeof accountOrId === "object" ? accountOrId.planNodeIds : undefined;
  if (hit?.scope.nodes?.length) return hit.scope;
  if (defaults?.length) return { accountId: scopeAccountKeys(accountOrId)[0] ?? "", nodes: defaults, restricted: true, protoByNode: {} };
  if (hit) return hit.scope;
  const canon = scopeAccountKeys(accountOrId)[0] ?? "";
  // A brand-new account is deliberately unassigned. It cannot be pushed until
  // the admin selects at least one concrete node.
  return { accountId: canon, nodes: [], restricted: true, protoByNode: {} };
}

/**
 * Persist a scope. Returns a promise that resolves once the panel server has
 * durably stored it — every caller that pushes to nodes right afterwards MUST
 * await it, otherwise the server rebuilds the node user set from the previous
 * scope and reports "0 accounts scoped to this node".
 */
export function saveScope(
  scope: AccountNodeScope,
  account?: string | ScopeAccountRef,
): Promise<boolean> {
  const all = readAndMigrate();
  // Resolve the entry the admin is editing. Legacy panels keyed assignments by
  // the account UUID; newer saves pass the protocol-row id. Updating the row
  // that already exists (instead of creating a second alias) keeps one
  // authoritative entry, and clearing the other aliases stops a stale non-empty
  // duplicate from shadowing a later "remove every node" save on the server.
  const ref = account ?? scope.accountId;
  const existing = findScopeEntry(all, ref);
  const canon = normalizeAccountKey(existing?.key || scope.accountId || scopeAccountKeys(ref)[0]);
  const previous = existing?.scope;
  const stale = new Set<string>();
  for (const alias of scopeAccountKeys(ref)) {
    const key = findScopeKey(all, alias);
    if (key && key !== canon) stale.add(key);
  }
  if (existing?.key && existing.key !== canon) stale.add(existing.key);
  for (const key of stale) delete all[key];
  const next: AccountNodeScope = { ...scope, accountId: canon };
  next.earningsNodeHistory = retainEarningsHistory(previous, next);
  if (!next.restricted && Array.isArray(next.nodes) && next.nodes.length > 0) {
    next.restricted = true;
  }
  all[canon] = next;
  const persisted = write(all, [...stale]);
  // Assigning an account to a node IS the admin action that provisions it.
  // Without this, auto-discovered nodes stayed `provisioned: false` forever and
  // `scopeAllowsNode()` reported "0 accounts scoped to this node" no matter what
  // the admin picked (markNodesProvisioned had no caller at all).
  if (Array.isArray(next.nodes) && next.nodes.length) {
    void import("@/lib/nodes-store")
      .then((m) => m.markNodesProvisioned(next.nodes as string[]))
      .catch(() => {});
  }
  return persisted;
}

export function clearScope(accountOrId: string | ScopeAccountRef): Promise<boolean> {
  const all = readAndMigrate();
  const keys = new Set<string>();
  for (const alias of scopeAccountKeys(accountOrId)) {
    const storedKey = findScopeKey(all, alias);
    if (storedKey) keys.add(storedKey);
  }
  for (const key of keys) delete all[key];
  // Always name every alias as removed, even when this tab holds no entry for
  // it: the write merges onto the panel's map, and a removal it does not know
  // about would simply come back.
  const removed = [...new Set([...keys, ...scopeAccountKeys(accountOrId)])];
  return write(all, removed);
}

export function scopeAllowsNode(
  accountOrId: string | ScopeAccountRef,
  nodeId: string,
  node?: ScopeNodeRef,
): boolean {
  // One rule, shared with the panel process — see account-scope-match.ts.
  return scopeAllowsNodeRef(getScope(accountOrId), {
    id: nodeId,
    uuid: node?.uuid,
    provisioned: node?.provisioned,
  });
}

/** True when the admin explicitly ticked this node for this account. */
export function accountExplicitlyPicksNode(
  accountOrId: string | ScopeAccountRef,
  node: ScopeNodeRef | string,
): boolean {
  const s = getScope(accountOrId);
  return !!s.restricted && scopeListMatchesNode(s.nodes, node);
}


/**
 * Which node(s) should this account's session/count be attributed to?
 *
 * This answers a DIFFERENT question than scopeAllowsNode (which asks "is this
 * account allowed on this node?"). Attribution needs a three-way decision:
 *
 *   never scoped (!restricted)                 -> []            (unassigned)
 *   restricted, some scoped nodes still exist  -> those nodes   (intersect with availableIds)
 *   restricted, all scoped nodes deleted       -> []            (ORPHAN — no valid home;
 *                                                                caller decides how to
 *                                                                surface. Do NOT silently
 *                                                                credit to master since
 *                                                                admin never granted it.)
 *
 * Five sites used to inline this with `allowed.length ? allowed : [masterId]`
 * — which conflated the orphan case with an unscoped account and would silently
 * attribute an unassigned account to the master node.
 * Always go through this helper.
 */
export function homeNodesFor(
  accountOrId: string | ScopeAccountRef,
  availableIds: Set<string> | Iterable<string>,
  _masterId: string,
): string[] {
  const s = getScope(accountOrId);
  if (!s.restricted) return [];
  const idSet = availableIds instanceof Set ? availableIds : new Set(availableIds);
  return s.nodes.filter((n) => idSet.has(n));
}

export function scopeAllowsProtocol(
  accountOrId: string | ScopeAccountRef,
  nodeId: string,
  proto: NodeProtocol,
): boolean {
  const s = getScope(accountOrId);
  if (s.protocols && s.protocols.length) return s.protocols.includes(proto);
  const list = s.protoByNode[nodeId];
  if (!list) return true;
  return list.includes(proto);
}

/** True when the admin has explicitly hidden this transport's config on this node. */
export function isTransportHiddenOnNode(
  accountOrId: string | ScopeAccountRef,
  nodeId: string,
  transport: XrayTransport,
): boolean {
  const s = getScope(accountOrId);
  return Boolean(s.hiddenByNode?.[nodeId]?.includes(transport));
}

export function scopeAllowsTransport(
  accountOrId: string | ScopeAccountRef,
  nodeId: string,
  transport: XrayTransport,
): boolean {
  const s = getScope(accountOrId);
  if (s.transports && s.transports.length) return s.transports.includes(transport);
  const list = s.transportsByNode?.[nodeId];
  if (!list) return true;
  return list.includes(transport);
}

// ── Test-only helpers ────────────────────────────────────────────────────────
// Exported so the unit tests can reset module-level state between cases without
// having to reload the module. Not used in application code.
/**
 * Every scope this browser currently holds.
 *
 * Sent with a node push so the panel can adopt an assignment whose KV write
 * never landed (offline tab, failed PUT, second admin). Without it the admin
 * sees "node selected" while the panel builds the node's user set from a map
 * that has no entry for the account, and reports "account has no assigned
 * node".
 */
export function unconfirmedScopeIds(): ReadonlySet<string> {
  return new Set(Array.from(unconfirmedScopes.keys(), normalizeAccountKey));
}

export function allScopes(): Record<string, AccountNodeScope> {
  return readAndMigrate();
}

export function __resetMigrationForTests() {
  try { window.localStorage.removeItem(MIGRATION_KEY); } catch { /* ignore */ }
}

/**
 * Rewrite node ids after two registry rows for the same physical box are
 * merged (see nodes-store dedupeRows). Without this, an account explicitly
 * restricted to the losing id would keep `restricted: true` with an id that no
 * longer exists — i.e. zero usable nodes.
 */
export function remapScopeNodeIds(idMap: Record<string, string>) {
  const pairs = Object.entries(idMap).filter(([from, to]) => from && to && from !== to);
  if (!pairs.length) return;
  const all = readAndMigrate();
  let touched = false;
  for (const scope of Object.values(all)) {
    if (!scope || typeof scope !== "object") continue;
    if (Array.isArray(scope.nodes)) {
      const next = [...new Set(scope.nodes.map((n) => idMap[n] ?? n))];
      if (next.join("|") !== scope.nodes.join("|")) { scope.nodes = next; touched = true; }
    }
    if (Array.isArray(scope.earningsNodeHistory)) {
      const next = [...new Set(scope.earningsNodeHistory.map((n) => idMap[n] ?? n))];
      if (next.join("|") !== scope.earningsNodeHistory.join("|")) { scope.earningsNodeHistory = next; touched = true; }
    }
    for (const bag of [scope.protoByNode, scope.transportsByNode, scope.hiddenByNode] as Array<Record<string, unknown[]> | undefined>) {
      if (!bag) continue;
      for (const [from, to] of pairs) {
        if (bag[from] === undefined) continue;
        if (bag[to] === undefined) bag[to] = bag[from];
        delete bag[from];
        touched = true;
      }
    }
  }
  if (touched) write(all);
}
