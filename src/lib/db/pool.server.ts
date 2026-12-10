// Shared async Postgres pool for the RELATIONAL layer (PROMPT.md §4).
//
// This is deliberately separate from `panel-pg.server.ts`. That module is the
// write-behind driver for the legacy key→JSON mirror and exposes a synchronous
// contract. The relational repositories below it are plain async SQL: indexed
// SELECT ... WHERE ... LIMIT on read, targeted INSERT/UPDATE on write.
//
// Postgres is REQUIRED in production (PROMPT.md §7). `assertRelationalDb()`
// makes that explicit instead of silently degrading to in-memory state; in dev
// (and in the Lovable preview build, where `pg` isn't installed) the helpers
// return null and callers answer 503 rather than lying with empty arrays.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { optionalModule, loadRepoModule } from "@/lib/optional-module.server";

export interface DbRow {
  [column: string]: any;
}

const g = globalThis as unknown as {
  __relPool?: any;
  __relPoolReady?: Promise<void>;
  __relPoolError?: string | null;
};

export function databaseUrl(): string {
  return process.env.PANEL_PG_URL || process.env.DATABASE_URL || "";
}

/** The shared pool, or null when Postgres is not configured/installed. */
export function pool(): any | null {
  if (g.__relPool !== undefined) return g.__relPool;
  const url = databaseUrl();
  if (!url) {
    g.__relPool = null;
    g.__relPoolError = "PANEL_PG_URL is not set";
    return null;
  }
  const pg = optionalModule<any>("pg");
  if (!pg?.Pool) {
    g.__relPool = null;
    g.__relPoolError = "the 'pg' package is not installed";
    return null;
  }
  const p = new pg.Pool({
    connectionString: url,
    max: Number(process.env.PANEL_PG_POOL || 12),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 8_000,
  });
  p.on?.("error", (e: Error) => {
    g.__relPoolError = e.message;
  });
  g.__relPool = p;
  g.__relPoolError = null;
  return p;
}

/** Ensure the relational tables exist. Runs at most once per process. */
export function ready(): Promise<void> {
  if (g.__relPoolReady) return g.__relPoolReady;
  g.__relPoolReady = (async () => {
    const p = pool();
    if (!p) return;
    const schema = await loadRepoModule<any>("scripts/pg-schema.mjs");
    if (!schema?.ensurePanelSchema) return;
    const client = await p.connect();
    try {
      await schema.ensurePanelSchema(client);
    } finally {
      client.release();
    }
  })().catch((e: Error) => {
    g.__relPoolError = e.message;
  });
  return g.__relPoolReady;
}

export function relationalDbError(): string | null {
  return g.__relPoolError ?? null;
}

export function relationalDbAvailable(): boolean {
  return pool() != null;
}

/** 503 Response when the relational store is unavailable, else null. */
export function assertRelationalDb(): Response | null {
  if (relationalDbAvailable()) return null;
  return Response.json(
    {
      ok: false,
      error: "database_unavailable",
      detail: relationalDbError() ?? "Postgres is required for this endpoint",
    },
    { status: 503, headers: { "cache-control": "no-store" } },
  );
}

/** Run a parameterised query. Returns [] when Postgres is unavailable. */
export async function query<T = DbRow>(sql: string, args: unknown[] = []): Promise<T[]> {
  const p = pool();
  if (!p) return [];
  await ready();
  const res = await p.query(sql, args);
  return (res?.rows ?? []) as T[];
}

/** Run several statements in one transaction. */
export async function tx(statements: Array<{ sql: string; args?: unknown[] }>): Promise<void> {
  const p = pool();
  if (!p || !statements.length) return;
  await ready();
  const client = await p.connect();
  try {
    await client.query("BEGIN");
    // Pipelined: `pg` keeps FIFO order per connection, so dispatching all
    // statements before awaiting turns N sequential round trips into ~1.
    // Every statement here is an independent DELETE/INSERT/UPSERT.
    await Promise.all(statements.map((s) => client.query(s.sql, s.args ?? [])));
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// ── pagination helpers ───────────────────────────────────────────────────
//
// PROMPT.md §7: no endpoint may return an unbounded array. Every list route
// funnels its query string through this.

export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 50;

export interface PageParams {
  limit: number;
  offset: number;
  search: string;
  /** Keyset ("seek") cursor — the sort key of the last row of the previous
   *  page. When present the repository skips OFFSET entirely, which is what
   *  keeps deep pagination O(limit) instead of O(offset) at 100k+ rows. */
  after?: string;
}

export function pageParams(url: URL): PageParams {
  const rawLimit = Number(url.searchParams.get("limit") ?? DEFAULT_PAGE_SIZE);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(rawLimit)))
    : DEFAULT_PAGE_SIZE;
  const rawOffset = Number(url.searchParams.get("offset") ?? url.searchParams.get("cursor") ?? 0);
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  const after = (url.searchParams.get("after") ?? "").slice(0, 128);
  const base: PageParams = {
    limit,
    offset,
    search: (url.searchParams.get("q") ?? "").trim().slice(0, 64),
  };
  return after ? { ...base, after } : base;
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  nextOffset: number | null;
  /** Pass back as ?after= to fetch the next page without OFFSET. Null when
   *  the current query shape has no stable keyset (e.g. a search result). */
  nextCursor?: string | null;
}

export function page<T>(
  items: T[],
  total: number,
  p: PageParams,
  nextCursor?: string | null,
): Page<T> {
  const nextOffset = p.offset + items.length;
  const more = p.after ? items.length >= p.limit : nextOffset < total;
  return {
    items,
    total,
    limit: p.limit,
    offset: p.offset,
    nextOffset: p.after ? null : nextOffset < total ? nextOffset : null,
    nextCursor: more ? (nextCursor ?? null) : null,
  };
}

/**
 * COUNT(*) over an unfiltered 100k+ row table is itself a full scan on every
 * page request. When there is no WHERE clause we take Postgres' planner
 * estimate instead — exact enough for "1,203,441 users" UI, free to read.
 */
export async function countOrEstimate(
  table: string,
  clause: string,
  args: unknown[],
): Promise<number> {
  if (!clause) {
    const est = await query<{ n: string }>(
      `SELECT GREATEST(reltuples, 0)::bigint::text AS n FROM pg_class WHERE oid = to_regclass($1)`,
      [table.trim().split(/\s+/)[0]], // strip any alias: "rel_users u" → "rel_users"
    );
    const n = Number(est[0]?.n ?? -1);
    // reltuples is -1 (or 0) before the first ANALYZE — fall through to exact.
    if (n >= 50_000) return n;
  }
  const rows = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM ${table} ${clause}`,
    args,
  );
  return Number(rows[0]?.n ?? 0);
}
