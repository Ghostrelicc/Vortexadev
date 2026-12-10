// Short-lived read coalescing for agent GETs.
//
//
// One account push fans out to every target node, and each node's builder
// re-read the SAME agent state: `/accounts` plus the six policy reads. With
// N nodes that is 7N sequential HTTP round trips against the agent for data
// that cannot change mid-push — the visible cost was a multi-second "push
// account" click. agentRead() collapses identical GETs issued inside the same
// short window (and any still in flight) onto one request.
//
// GET-only and deliberately short-lived: writes and `users.apply` never touch
// this path, and a 2s window is far below any human re-click while still
// covering a whole fan-out.

import { agentFetch, type AgentCall } from "@/lib/fleet.server";

const READ_TTL_MS = 2_000;

interface ReadEntry {
  at: number;
  promise: Promise<unknown>;
}

const readCache = new Map<string, ReadEntry>();

export async function agentRead<T>(
  call: AgentCall,
  path: string,
  opts: { forceRefresh?: boolean } = {},
): Promise<T | null> {
  const key = `${call.origin}${call.apiPrefix ?? "/api"}${path}\u0000${call.cookie}\u0000${call.internalToken ?? ""}`;
  const now = Date.now();
  const hit = readCache.get(key);
  if (opts.forceRefresh) readCache.delete(key);
  // Account creation is immediately followed by an authoritative node push.
  // That push must not reuse the list response fetched just before POST
  // /accounts, otherwise the freshly-created user is absent from every set
  // and only a later manual push works. A fresh read replaces the cache entry,
  // so all parallel node builders still coalesce onto this one new request.
  if (!opts.forceRefresh && hit && now - hit.at < READ_TTL_MS) return hit.promise as Promise<T | null>;

  const promise = agentFetch<T>(call, path).catch((error) => {
    readCache.delete(key);
    throw error;
  });
  readCache.set(key, { at: now, promise });

  if (readCache.size > 200) {
    for (const [k, v] of readCache) if (now - v.at >= READ_TTL_MS) readCache.delete(k);
  }
  return promise;
}
