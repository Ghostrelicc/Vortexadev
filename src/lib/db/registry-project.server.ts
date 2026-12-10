// PROMPT.md §3 — relational projection for the two registries that are NOT
// written through a panel-domain table.
//
// The Phase-1 dual-write shim is gone with `GET/PUT /api/panel/state` (§10):
// every browser store now writes straight into its own relational table. What
// remains here is not a mirror of a KV blob — it is the write path for the two
// feeds that arrive from outside the browser:
//
//   • the node registry (`PUT /api/panel/kv/nodes.v1`, written by the panel
//     itself and by node pairing) → `rel_nodes`
//   • agent-reported accounts and heartbeat usage deltas → `rel_users`,
//     `rel_user_traffic`, `rel_nodes_*_usage_history`
//
// Everything here stays fire-and-forget: a projection failure must never break
// the request path that produced the write.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { relationalDbAvailable, tx } from "@/lib/db/pool.server";
import { liveStatusOf, type CapacityNode } from "@/lib/fleet-math";
import { upsertNodeStatement, type NodeUpsert } from "@/lib/db/nodes.repo.server";
import {
  addUserTrafficStatement,
  upsertUserStatement,
  type UserUpsert,
} from "@/lib/db/users.repo.server";
import {
  addNodeUsageStatement,
  addNodeUserUsageStatement,
} from "@/lib/db/traffic.repo.server";

function parse<T>(raw: unknown): T | null {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function nodeUpsertFrom(row: any, now: number): NodeUpsert | null {
  const id = typeof row?.id === "string" ? row.id : "";
  if (!id) return null;
  const capacity = row as CapacityNode;
  return {
    id,
    name: String(row.tag ?? row.name ?? id),
    address: String(row.host ?? row.address ?? row.ip ?? ""),
    status: String(row.status ?? "enabled"),
    liveStatus: liveStatusOf(capacity, now),
    version: String(row.version ?? ""),
    country: String(row.country ?? row.region ?? ""),
    isMaster: Boolean(row.isMaster),
    agentPort: Number(row.agentPort ?? row.port ?? 0) || 0,
    lastSeenAt: Number(row.lastSeenAt ?? 0) || 0,
    installedAt: row.installedAt == null ? null : Number(row.installedAt),
    createdAt: Number(row.createdAt ?? now),
  };
}

/** The nodes registry as written by the node store (not via the mirror PUT). */
export function projectNodeRows(rows: unknown): void {
  if (!relationalDbAvailable() || !Array.isArray(rows)) return;
  const now = Date.now();
  const statements = rows
    .map((r) => nodeUpsertFrom(r, now))
    .filter((n): n is NodeUpsert => n != null)
    .map((n) => upsertNodeStatement(n, now));
  if (statements.length) void tx(statements).catch(() => {});
}

/** Accounts pulled from the agent API — mirrored into `rel_users`. */
export function projectAccounts(accounts: unknown): void {
  if (!relationalDbAvailable() || !Array.isArray(accounts)) return;
  const now = Date.now();
  const statements = accounts
    .map((a: any): UserUpsert | null => {
      const username = String(a?.username ?? "").trim();
      if (!username) return null;
      const expire = a?.expiresAt ? new Date(a.expiresAt).getTime() : NaN;
      return {
        id: String(a.id ?? username),
        username,
        status: String(a.status ?? "active"),
        expireAt: Number.isFinite(expire) ? expire : null,
        trafficLimitBytes: Math.max(0, Number(a.quotaGb ?? 0) || 0) * 1024 ** 3,
        ipLimit: Number(a.ipLimit ?? 0) || 0,
        telegramId: a.telegramId ? String(a.telegramId) : null,
      };
    })
    .filter((u): u is UserUpsert => u != null)
    .map((u) => upsertUserStatement(u, now));
  if (statements.length) void tx(statements).catch(() => {});
}

export interface HeartbeatUsageDelta {
  username: string;
  up: number;
  down: number;
}

/**
 * Heartbeat ingestion → relational usage history. Deltas only, so every write
 * is an indexed UPSERT on one bucket row rather than a document rewrite.
 */
export function projectHeartbeatUsage(
  nodeId: string,
  deltas: HeartbeatUsageDelta[],
  at = Date.now(),
): void {
  if (!relationalDbAvailable() || !nodeId || !deltas.length) return;
  const statements: Array<{ sql: string; args?: unknown[] }> = [];
  let nodeUp = 0;
  let nodeDown = 0;

  for (const d of deltas) {
    const user = String(d.username ?? "").trim();
    const up = Math.max(0, Number(d.up) || 0);
    const down = Math.max(0, Number(d.down) || 0);
    if (!user || (!up && !down)) continue;
    nodeUp += up;
    nodeDown += down;
    statements.push(addNodeUserUsageStatement(nodeId, user, at, up, down));
    statements.push(addUserTrafficStatement(user, up, down, at));
  }
  if (nodeUp || nodeDown) {
    statements.unshift(addNodeUsageStatement(nodeId, at, nodeUp, nodeDown));
  }
  if (statements.length) void tx(statements).catch(() => {});
}
