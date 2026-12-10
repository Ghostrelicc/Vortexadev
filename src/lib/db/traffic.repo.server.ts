// Relational repository: usage history.
//
// Hourly buckets in real tables, indexed on (node_id, bucket_start) and
// (username, bucket_start), so "traffic for user X over the last 30 days" is
// one indexed SQL aggregate instead of a scan over a 50k-row in-memory
// journal (PROMPT.md §1.4).

import { page, query, type Page, type PageParams } from "@/lib/db/pool.server";

export const HOUR_MS = 3_600_000;

export function bucketOf(ts: number): number {
  return Math.floor(ts / HOUR_MS) * HOUR_MS;
}

export interface UsageBucket {
  bucketStart: number;
  upBytes: number;
  downBytes: number;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function toBucket(r: any): UsageBucket {
  return {
    bucketStart: Number(r.bucket_start ?? 0),
    upBytes: Number(r.up_bytes ?? 0),
    downBytes: Number(r.down_bytes ?? 0),
  };
}

export interface RangeParams extends PageParams {
  from: number;
  to: number;
}

export function rangeParams(url: URL, base: PageParams): RangeParams {
  const now = Date.now();
  const to = Number(url.searchParams.get("to")) || now;
  const days = Math.min(400, Math.max(1, Number(url.searchParams.get("days")) || 7));
  const from = Number(url.searchParams.get("from")) || to - days * 24 * HOUR_MS;
  return { ...base, from: Math.min(from, to), to };
}

export async function nodeUsage(nodeId: string, r: RangeParams): Promise<Page<UsageBucket>> {
  const countRows = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM rel_nodes_usage_history
      WHERE node_id = $1 AND bucket_start BETWEEN $2 AND $3`,
    [nodeId, r.from, r.to],
  );
  const rows = await query(
    `SELECT bucket_start, up_bytes, down_bytes FROM rel_nodes_usage_history
      WHERE node_id = $1 AND bucket_start BETWEEN $2 AND $3
      ORDER BY bucket_start DESC LIMIT $4 OFFSET $5`,
    [nodeId, r.from, r.to, r.limit, r.offset],
  );
  return page(rows.map(toBucket), Number(countRows[0]?.n ?? 0), r);
}

/** Resolve the identity keys an account's usage rows can live under.
 *
 *  Ingest writes the canonical account UUID, but installations upgraded from an
 *  older ingest still hold rows keyed by the panel username. Callers may hand
 *  us either. We return the keys in precedence order (UUID first) — the reader
 *  below picks ONE of them, it never sums them, because both keys can describe
 *  the same physical bytes. */
async function identityKeys(key: string): Promise<string[]> {
  const rows = await query<{ id: string; username: string }>(
    `SELECT id, username FROM rel_users WHERE id = $1 OR username = $1 LIMIT 1`,
    [key],
  );
  const row = rows[0];
  if (!row) return [key];
  return [...new Set([String(row.id), String(row.username), key].filter(Boolean))];
}

/** Which identity key actually carries usage in this window? First key with
 *  rows wins — precedence, not byte count, so a stale username-keyed legacy row
 *  can never outrank the canonical UUID series. */
async function winningKey(keys: string[], from: number, to: number): Promise<string> {
  for (const k of keys) {
    const rows = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM rel_nodes_user_usage_history
        WHERE username = $1 AND bucket_start BETWEEN $2 AND $3`,
      [k, from, to],
    );
    if (Number(rows[0]?.n ?? 0) > 0) return k;
  }
  return keys[0] ?? "";
}

export async function userUsage(username: string, r: RangeParams): Promise<Page<UsageBucket>> {
  const key = await winningKey(await identityKeys(username), r.from, r.to);
  const countRows = await query<{ n: string }>(
    `SELECT COUNT(DISTINCT bucket_start)::text AS n FROM rel_nodes_user_usage_history
      WHERE username = $1 AND bucket_start BETWEEN $2 AND $3`,
    [key, r.from, r.to],
  );
  const rows = await query(
    // SUM here folds the SAME account's rows across DIFFERENT nodes into one
    // hourly bucket — that is addition of disjoint measurements, not aliasing.
    `SELECT bucket_start, SUM(up_bytes)::bigint AS up_bytes, SUM(down_bytes)::bigint AS down_bytes
       FROM rel_nodes_user_usage_history
      WHERE username = $1 AND bucket_start BETWEEN $2 AND $3
      GROUP BY bucket_start
      ORDER BY bucket_start DESC LIMIT $4 OFFSET $5`,
    [key, r.from, r.to, r.limit, r.offset],
  );
  return page(rows.map(toBucket), Number(countRows[0]?.n ?? 0), r);
}


/** One number, cheap to cache — never ship the rows it was computed from. */
export async function fleetUsageTotal(from: number, to: number): Promise<{ up: number; down: number }> {
  const rows = await query<any>(
    `SELECT COALESCE(SUM(up_bytes),0)::text AS up, COALESCE(SUM(down_bytes),0)::text AS down
       FROM rel_nodes_usage_history WHERE bucket_start BETWEEN $1 AND $2`,
    [from, to],
  );
  return { up: Number(rows[0]?.up ?? 0), down: Number(rows[0]?.down ?? 0) };
}

export function addNodeUsageStatement(nodeId: string, ts: number, up: number, down: number) {
  return {
    sql: `INSERT INTO rel_nodes_usage_history (node_id, bucket_start, up_bytes, down_bytes)
          VALUES ($1,$2,$3,$4)
          ON CONFLICT (node_id, bucket_start) DO UPDATE SET
            up_bytes = rel_nodes_usage_history.up_bytes + excluded.up_bytes,
            down_bytes = rel_nodes_usage_history.down_bytes + excluded.down_bytes`,
    args: [nodeId, bucketOf(ts), up, down],
  };
}

export function addNodeUserUsageStatement(
  nodeId: string,
  username: string,
  ts: number,
  up: number,
  down: number,
) {
  return {
    sql: `INSERT INTO rel_nodes_user_usage_history (node_id, username, bucket_start, up_bytes, down_bytes)
          VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (node_id, username, bucket_start) DO UPDATE SET
            up_bytes = rel_nodes_user_usage_history.up_bytes + excluded.up_bytes,
            down_bytes = rel_nodes_user_usage_history.down_bytes + excluded.down_bytes`,
    args: [nodeId, username, bucketOf(ts), up, down],
  };
}

/** Retention: drop buckets older than `days`. Called by the worker. */
export async function pruneUsage(days = 400): Promise<void> {
  const cutoff = Date.now() - days * 24 * HOUR_MS;
  await query(`DELETE FROM rel_nodes_usage_history WHERE bucket_start < $1`, [cutoff]);
  await query(`DELETE FROM rel_nodes_user_usage_history WHERE bucket_start < $1`, [cutoff]);
}
