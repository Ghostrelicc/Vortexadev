// THE single, storage-agnostic account-node scope matcher.
//
// It exists because the browser store (account-node-scope-store.ts) and the
// panel process (node-sync.server.ts) each used to carry their own copy of the
// rule. One checked `scope.nodes.includes(node.id)`, the other was uuid-aware,
// so an account ticked for a node by uuid was selected by one path and dropped
// by the other — the account UI said "Assigned nodes: sg-sin-05" while the node
// reported "0 accounts scoped to this node".
//
// Both sides now import from here. Do not re-inline these rules anywhere.

/** Identity of a node as far as scope matching is concerned. */
export interface ScopeNodeRef {
  id?: string;
  /** Stable primary key; `id` is a human-editable, reusable label. */
  uuid?: string;
  /** The panel host is operational by definition even when an older registry
   * row retained provisioned=false. */
  isMaster?: boolean;
  provisioned?: boolean;
}

/** The subset of a scope the matcher needs. */
export interface ScopeLike {
  nodes?: string[];
  restricted?: boolean;
}

/** The identities one account can be known by in a stored scope map. */
export interface ScopeAccountRef {
  id?: string | null;
  uuid?: string | null;
  accountUuid?: string | null;
  planNodeIds?: string[];
}

/**
 * Every map key a scope for this account may live under, canonical first.
 *
 * The panel server already resolves `[account.id, account.accountUuid,
 * account.uuid]` when it builds a node's user set; the browser used to look up
 * exactly one of them. A scope saved by an older build under the account UUID
 * therefore rendered as "no nodes assigned" (and produced no connection
 * profiles) while delivery still worked. Both sides must search the same set.
 */
export function scopeAccountKeys(
  account: string | ScopeAccountRef | null | undefined,
): string[] {
  if (typeof account === "string") {
    const key = account.trim().toLowerCase();
    return key ? [key] : [];
  }
  const keys = [account?.id, account?.accountUuid, account?.uuid]
    .map((value) => String(value ?? "").trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(keys)];
}

/**
 * Does this explicit node list name this node? Scope lists are mid-migration
 * from label keys to uuid keys, so either identifier counts as an explicit
 * tick.
 */
export function scopeListMatchesNode(
  list: string[] | undefined,
  node: ScopeNodeRef | string | undefined,
): boolean {
  if (!list || !list.length || !node) return false;
  const ref: ScopeNodeRef = typeof node === "string" ? { id: node } : node;
  const normalizedIds = new Set(list.map((value) => String(value ?? "").trim().toLowerCase()));
  return (
    (!!ref.id && normalizedIds.has(String(ref.id).trim().toLowerCase())) ||
    (!!ref.uuid && normalizedIds.has(String(ref.uuid).trim().toLowerCase()))
  );
}

/** True when the admin explicitly ticked this node for this scope. */
export function scopeExplicitlyPicksNode(
  scope: ScopeLike | undefined,
  node: ScopeNodeRef | string | undefined,
): boolean {
  return !!scope?.restricted && scopeListMatchesNode(scope.nodes, node);
}

/**
 * Is this account allowed on this node?
 *
 *   not restricted -> no nodes. Every account needs an explicit assignment
 *                     before credentials may be delivered anywhere.
 *   restricted     -> only the ticked ids/uuids (an empty list means zero
 *                     nodes, never "all nodes")
 */
export function scopeAllowsNodeRef(
  scope: ScopeLike | undefined,
  node: ScopeNodeRef | string | undefined,
): boolean {
  if (!scope?.restricted) {
    return false;
  }
  return scopeListMatchesNode(scope.nodes, node);
}

export function findScopeEntry<T extends ScopeLike>(
  all: Record<string, T>,
  account: string | ScopeAccountRef,
): { key: string; scope: T } | undefined {
  let empty: { key: string; scope: T } | undefined;
  for (const wanted of scopeAccountKeys(account)) {
    const key = Object.hasOwn(all, wanted) ? wanted : Object.keys(all).find((item) => item.trim().toLowerCase() === wanted);
    if (!key) continue;
    const scope = all[key];
    if (!scope || typeof scope !== "object") continue;
    if (scope.restricted && Array.isArray(scope.nodes) && scope.nodes.length) {
      return { key, scope };
    }
    empty ??= { key, scope };
  }
  return empty;
}
