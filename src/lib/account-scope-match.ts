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
