// Relational repository: users + their traffic counter.
//
// `rel_user_traffic` holds ONE row per user, updated in place — no journal
// rescans (PROMPT.md §4). Listing joins the two tables and is always paginated.

import {
  countOrEstimate,
  page,
  pageParams,
  query,
  type Page,
  type PageParams,
} from "@/lib/db/pool.server";

export interface UserRecord {
  id: string;
  username: string;
  status: string;
  expireAt: number | null;
  trafficLimitBytes: number;
  ipLimit: number;
  telegramId: string | null;
  usedBytes: number;
  upBytes: number;
  downBytes: number;
  createdAt: number;
  updatedAt: number;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function toUser(r: any): UserRecord {
  return {
    id: String(r.id),
    username: String(r.username ?? ""),
    status: String(r.status ?? "active"),
    expireAt: r.expire_at == null ? null : Number(r.expire_at),
    trafficLimitBytes: Number(r.traffic_limit_bytes ?? 0),
    ipLimit: Number(r.ip_limit ?? 0),
    telegramId: r.telegram_id == null ? null : String(r.telegram_id),
    usedBytes: Number(r.total_bytes ?? 0),
    upBytes: Number(r.up_bytes ?? 0),
    downBytes: Number(r.down_bytes ?? 0),
    createdAt: Number(r.created_at ?? 0),
    updatedAt: Number(r.updated_at ?? 0),
  };
}

export interface UserFilter extends PageParams {
  status?: string;
  sort: "username" | "usage" | "expiry";
}

export function userFilter(url: URL): UserFilter {
  const base = pageParams(url);
  const status = (url.searchParams.get("status") ?? "").trim();
  const raw = url.searchParams.get("sort");
  const sort: UserFilter["sort"] =
    raw === "usage" || raw === "expiry" ? raw : "username";
  return status ? { ...base, status, sort } : { ...base, sort };
}

// Heartbeat ingest keys `rel_user_traffic` by the CANONICAL account UUID, but
// installations upgraded from the older ingest still hold rows keyed by the
// panel username. Join both and take the UUID row first — COALESCE, never a
// sum, because the two rows can describe the same physical bytes.
const TRAFFIC_JOIN = `
       LEFT JOIN rel_user_traffic ti ON ti.username = u.id
       LEFT JOIN rel_user_traffic tn ON tn.username = u.username`;
const TRAFFIC_COLS = `
       COALESCE(ti.up_bytes, tn.up_bytes) AS up_bytes,
       COALESCE(ti.down_bytes, tn.down_bytes) AS down_bytes,
       COALESCE(ti.total_bytes, tn.total_bytes) AS total_bytes`;

const ORDER: Record<UserFilter["sort"], string> = {
  username: "u.username ASC",
  usage: "COALESCE(ti.total_bytes, tn.total_bytes, 0) DESC, u.username ASC",
  expiry: "u.expire_at ASC NULLS LAST, u.username ASC",
};


export async function listUsers(f: UserFilter): Promise<Page<UserRecord>> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.status) {
    args.push(f.status);
    where.push(`u.status = $${args.length}`);
  }
  if (f.search) {
    // ILIKE so idx_rel_users_username_trgm (GIN/pg_trgm) is usable; at 100k+
    // rows LOWER(username) LIKE '%q%' was a sequential scan.
    args.push(`%${f.search}%`);
    where.push(`u.username ILIKE $${args.length}`);
  }

  // Keyset ("seek") pagination for the default username-ordered listing:
  // OFFSET 90000 makes Postgres walk and discard 90k rows, so page latency
  // grew linearly with depth. `username` is UNIQUE, so it is a total order
  // and a safe cursor. Other sorts (usage/expiry) keep OFFSET — they are
  // "top N" screens that are never paged deeply.
  const keyset = !!f.after && f.sort === "username";
  if (keyset) {
    args.push(f.after);
    where.push(`u.username > $${args.length}`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  // The cursor lives in the WHERE clause, so it must not skew the total.
  const countWhere = keyset ? where.slice(0, -1) : where;
  const countClause = countWhere.length ? `WHERE ${countWhere.join(" AND ")}` : "";
  const total = await countOrEstimate(
    "rel_users u",
    countClause,
    keyset ? args.slice(0, -1) : args,
  );

  const rows = await query(
    `SELECT u.*, ${TRAFFIC_COLS}
       FROM rel_users u${TRAFFIC_JOIN}
       ${clause}
      ORDER BY ${ORDER[f.sort]}
      LIMIT $${args.length + 1}${keyset ? "" : ` OFFSET $${args.length + 2}`}`,
    keyset ? [...args, f.limit] : [...args, f.limit, f.offset],
  );
  const items = rows.map(toUser);
  const cursor = f.sort === "username" ? (items[items.length - 1]?.username ?? null) : null;
  return page(items, total, f, cursor);
}

export async function getUser(username: string): Promise<UserRecord | null> {
  const rows = await query(
    `SELECT u.*, ${TRAFFIC_COLS}
       FROM rel_users u${TRAFFIC_JOIN}
      WHERE u.username = $1 OR u.id = $1`,
    [username],
  );
  return rows[0] ? toUser(rows[0]) : null;
}


export interface UserUpsert {
  id: string;
  username: string;
  status?: string;
  expireAt?: number | null;
  trafficLimitBytes?: number;
  ipLimit?: number;
  telegramId?: string | null;
  createdAt?: number;
}

export function upsertUserStatement(u: UserUpsert, now = Date.now()) {
  return {
    sql: `INSERT INTO rel_users
            (id, username, status, expire_at, traffic_limit_bytes, ip_limit,
             telegram_id, created_at, updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON CONFLICT (username) DO UPDATE SET
            id = excluded.id,
            status = excluded.status,
            expire_at = excluded.expire_at,
            traffic_limit_bytes = excluded.traffic_limit_bytes,
            ip_limit = excluded.ip_limit,
            telegram_id = excluded.telegram_id,
            updated_at = excluded.updated_at`,
    args: [
      u.id,
      u.username,
      u.status ?? "active",
      u.expireAt ?? null,
      u.trafficLimitBytes ?? 0,
      u.ipLimit ?? 0,
      u.telegramId ?? null,
      u.createdAt ?? now,
      now,
    ],
  };
}

/** Absolute counter write — one row, updated in place. */
export function setUserTrafficStatement(
  username: string,
  up: number,
  down: number,
  now = Date.now(),
) {
  return {
    sql: `INSERT INTO rel_user_traffic (username, up_bytes, down_bytes, total_bytes, updated_at)
          VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (username) DO UPDATE SET
            up_bytes = GREATEST(rel_user_traffic.up_bytes, excluded.up_bytes),
            down_bytes = GREATEST(rel_user_traffic.down_bytes, excluded.down_bytes),
            total_bytes = GREATEST(rel_user_traffic.total_bytes, excluded.total_bytes),
            updated_at = excluded.updated_at`,
    args: [username, up, down, up + down, now],
  };
}

/** Delta write — used by heartbeat ingestion. */
export function addUserTrafficStatement(
  username: string,
  up: number,
  down: number,
  now = Date.now(),
) {
  return {
    sql: `INSERT INTO rel_user_traffic (username, up_bytes, down_bytes, total_bytes, updated_at)
          VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (username) DO UPDATE SET
            up_bytes = rel_user_traffic.up_bytes + excluded.up_bytes,
            down_bytes = rel_user_traffic.down_bytes + excluded.down_bytes,
            total_bytes = rel_user_traffic.total_bytes + excluded.total_bytes,
            updated_at = excluded.updated_at`,
    args: [username, up, down, up + down, now],
  };
}

/** Aggregate for the dashboard — a number, not the rows it came from. */
export async function userSummary(now = Date.now()): Promise<{
  total: number;
  active: number;
  expired: number;
  totalBytes: number;
}> {
  const rows = await query<any>(
    `SELECT
       COUNT(*)::text AS total,
       COUNT(*) FILTER (WHERE status = 'active' AND (expire_at IS NULL OR expire_at > $1))::text AS active,
       COUNT(*) FILTER (WHERE expire_at IS NOT NULL AND expire_at <= $1)::text AS expired,
       COALESCE((SELECT SUM(total_bytes) FROM rel_user_traffic), 0)::text AS bytes
     FROM rel_users`,
    [now],
  );
  const r = rows[0] ?? {};
  return {
    total: Number(r.total ?? 0),
    active: Number(r.active ?? 0),
    expired: Number(r.expired ?? 0),
    totalBytes: Number(r.bytes ?? 0),
  };
}
