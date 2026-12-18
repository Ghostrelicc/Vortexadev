// Per-account outbound routing, resolvable per node.
//
// An outbound (WARP, a WireGuard peer, a custom Xray URI) is only usable on a
// node where it has actually been provisioned. Sending a user through an
// outbound the node does not have takes their internet away, so the panel lets
// the admin say *where* the routing choice applies:
//
//   byNode[nodeId]   -> outbound used on that one node
//                       ("" or missing = use the node default)
//
// Mirrored to the panel KV store like the other account-scoped settings so it
// survives a browser change.

export interface AccountOutboundScope {
  /** Legacy global value. New routing is per-node and defaults to Direct. */
  default: string | null;
  /** Node ID to outbound ID. An empty choice follows the node default. */
  byNode: Record<string, string>;
  siteExemptByNode?: Record<string, boolean>;
}
export const DIRECT_NODE_OUTBOUND = "@direct";

export async function saveAccountRouting(
  accountIds: string[], byNode: Record<string, string>, siteExemptByNode: Record<string, boolean>,
) {
  const result = await patchScopes(Object.fromEntries(accountIds.map((id) => [id, { byNode, siteExemptByNode }])));
  return result !== null;
}

const KEY = "grvpn.accountOutbound.v1";
const KV_KEY = "accountOutbounds.v1";

type All = Record<string, AccountOutboundScope>;

function read(): All {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(KEY) : null;
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" ? (v as All) : {};
  } catch { return {}; }
}
function cache(scopes: All) {
  try { window.localStorage.setItem(KEY, JSON.stringify(scopes)); } catch { /* optional cache */ }
}

export async function loadOutboundScopes(): Promise<All> {
  const { kvGet } = await import("./panel-kv");
  const remote = await kvGet<All>(KV_KEY);
  if (remote) cache(remote);
  return remote ?? read();
}

async function patchScopes(patch: Record<string, unknown>, remove: string[] = []) {
  const { kvPatch } = await import("./panel-kv");
  const result = await kvPatch<All>(KV_KEY, patch, remove);
  if (result) cache(result);
  return result;
}

export async function saveNodeOutbound(accountId: string, nodeId: string, outboundId: string, nodeUuid?: string) {
  const byNode: Record<string, string | null> = { [nodeId]: outboundId };
  if (nodeUuid && nodeUuid !== nodeId) byNode[nodeUuid] = null;
  const result = await patchScopes({ [accountId]: { byNode } });
  if (!result) throw new Error("Could not save the outbound assignment. Try again.");
  return result;
}

/** Forget a deleted account's outbound routing so a recreated account with the
 *  same username never inherits it. Returns true when something was removed. */
export function clearOutboundScope(accountId: string): boolean {
  const all = read();
  if (!(accountId in all)) return false;
  delete all[accountId];
  cache(all);
  void patchScopes({}, [accountId]);
  return true;
}


/** Drop overrides for nodes that no longer exist. */
export function pruneOutboundScopes(keepNodeIds: string[]) {
  const keep = new Set(keepNodeIds);
  const patch: Record<string, unknown> = {};
  for (const [id, scope] of Object.entries(read())) {
    const removed = Object.keys(scope.byNode ?? {}).filter((nodeId) => !keep.has(nodeId));
    if (removed.length) patch[id] = { byNode: Object.fromEntries(removed.map((nodeId) => [nodeId, null])) };
  }
  if (Object.keys(patch).length) void patchScopes(patch);
}

export async function clearOutboundReferences(outboundId: string) {
  const patch: Record<string, unknown> = {};
  for (const [id, scope] of Object.entries(await loadOutboundScopes())) {
    const removed = Object.entries(scope.byNode ?? {}).filter(([, value]) => value === outboundId);
    if (removed.length) patch[id] = { byNode: Object.fromEntries(removed.map(([nodeId]) => [nodeId, ""])) };
  }
  if (Object.keys(patch).length && !await patchScopes(patch)) {
    throw new Error("Outbound removed, but its account assignments could not be cleared.");
  }
  return Object.keys(patch).length;
}
