// Relational repository: nodes.
//
// Replaces "load the whole nodes.v1 JSON blob and .filter() it in JS" with
// indexed SQL. Reads are paginated (PROMPT.md §5.2), writes are targeted
// upserts (§4).

import { page, pageParams, query, type Page, type PageParams } from "@/lib/db/pool.server";

export interface NodeRecord {
  id: string;
  name: string;
  address: string;
  status: string;
  liveStatus: string;
  version: string;
  country: string;
  isMaster: boolean;
  agentPort: number;
  lastSeenAt: number;
  installedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function toNode(r: any): NodeRecord {
  return {
    id: String(r.id),
    name: String(r.name ?? ""),
    address: String(r.address ?? ""),
    status: String(r.status ?? "enabled"),
    liveStatus: String(r.live_status ?? "pending"),
    version: String(r.version ?? ""),
    country: String(r.country ?? ""),
    isMaster: Boolean(r.is_master),
    agentPort: Number(r.agent_port ?? 0),
    lastSeenAt: Number(r.last_seen_at ?? 0),
    installedAt: r.installed_at == null ? null : Number(r.installed_at),
    createdAt: Number(r.created_at ?? 0),
    updatedAt: Number(r.updated_at ?? 0),
  };
}

export interface NodeFilter extends PageParams {
  status?: string;
}

export function nodeFilter(url: URL): NodeFilter {
  const base = pageParams(url);
  const status = (url.searchParams.get("status") ?? "").trim();
  return status ? { ...base, status } : base;
}

export async function listNodes(f: NodeFilter): Promise<Page<NodeRecord>> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.status) {
    args.push(f.status);
    where.push(`status = $${args.length}`);
  }
  if (f.search) {
    args.push(`%${f.search}%`);
    where.push(`(name ILIKE $${args.length} OR id ILIKE $${args.length} OR address ILIKE $${args.length})`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const countRows = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM rel_nodes ${clause}`,
    args,
  );
  const total = Number(countRows[0]?.n ?? 0);

  const rows = await query(
    `SELECT * FROM rel_nodes ${clause}
     ORDER BY is_master DESC, last_seen_at DESC, id ASC
     LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, f.limit, f.offset],
  );
  return page(rows.map(toNode), total, f);
}

export async function getNode(id: string): Promise<NodeRecord | null> {
  const rows = await query(`SELECT * FROM rel_nodes WHERE id = $1`, [id]);
  return rows[0] ? toNode(rows[0]) : null;
}

/** Aggregate counters for the dashboard — computed in SQL, not in JS. */
export async function nodeSummary(): Promise<{
  total: number;
  online: number;
  offline: number;
  disabled: number;
}> {
  const rows = await query<any>(
    `SELECT
       COUNT(*)::text AS total,
       COUNT(*) FILTER (WHERE status <> 'disabled' AND live_status = 'online')::text AS online,
       COUNT(*) FILTER (WHERE status <> 'disabled' AND live_status <> 'online')::text AS offline,
       COUNT(*) FILTER (WHERE status = 'disabled')::text AS disabled
     FROM rel_nodes`,
  );
  const r = rows[0] ?? {};
  return {
    total: Number(r.total ?? 0),
    online: Number(r.online ?? 0),
    offline: Number(r.offline ?? 0),
    disabled: Number(r.disabled ?? 0),
  };
}

export interface NodeUpsert {
  id: string;
  name?: string;
  address?: string;
  status?: string;
  liveStatus?: string;
  version?: string;
  country?: string;
  isMaster?: boolean;
  agentPort?: number;
  lastSeenAt?: number;
  installedAt?: number | null;
  createdAt?: number;
}

export function upsertNodeStatement(n: NodeUpsert, now = Date.now()) {
  return {
    sql: `INSERT INTO rel_nodes
            (id, name, address, status, live_status, version, country, is_master,
             agent_port, last_seen_at, installed_at, created_at, updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
          ON CONFLICT (id) DO UPDATE SET
            name = excluded.name,
            address = excluded.address,
            status = excluded.status,
            live_status = excluded.live_status,
            version = excluded.version,
            country = excluded.country,
            is_master = excluded.is_master,
            agent_port = excluded.agent_port,
            last_seen_at = GREATEST(rel_nodes.last_seen_at, excluded.last_seen_at),
            installed_at = COALESCE(excluded.installed_at, rel_nodes.installed_at),
            updated_at = excluded.updated_at`,
    args: [
      n.id,
      n.name ?? "",
      n.address ?? "",
      n.status ?? "enabled",
      n.liveStatus ?? "pending",
      n.version ?? "",
      n.country ?? "",
      n.isMaster ?? false,
      n.agentPort ?? 0,
      n.lastSeenAt ?? 0,
      n.installedAt ?? null,
      n.createdAt ?? now,
      now,
    ],
  };
}

export function deleteNodeStatement(id: string) {
  return { sql: `DELETE FROM rel_nodes WHERE id = $1`, args: [id] };
}
