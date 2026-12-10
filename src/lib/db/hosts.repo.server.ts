// Relational repository: hosts (PROMPT.md §4).
//
// Indexed SELECT ... WHERE ... LIMIT on read, targeted upsert on write. No
// endpoint built on this may return an unbounded array (§7).

import { page, pageParams, query, type Page, type PageParams } from "@/lib/db/pool.server";

export interface HostRecord {
  id: string;
  nodeId: string | null;
  address: string;
  port: number;
  protocol: string;
  remark: string;
  enabled: boolean;
  updatedAt: number;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function toHost(r: any): HostRecord {
  return {
    id: String(r.id),
    nodeId: r.node_id == null ? null : String(r.node_id),
    address: String(r.address ?? ""),
    port: Number(r.port ?? 0),
    protocol: String(r.protocol ?? ""),
    remark: String(r.remark ?? ""),
    enabled: Boolean(r.enabled),
    updatedAt: Number(r.updated_at ?? 0),
  };
}

export interface HostFilter extends PageParams {
  nodeId?: string;
  protocol?: string;
  enabled?: boolean;
}

export function hostFilter(url: URL): HostFilter {
  const base = pageParams(url);
  const nodeId = (url.searchParams.get("nodeId") ?? "").trim();
  const protocol = (url.searchParams.get("protocol") ?? "").trim();
  const enabledRaw = url.searchParams.get("enabled");
  return {
    ...base,
    ...(nodeId ? { nodeId } : {}),
    ...(protocol ? { protocol } : {}),
    ...(enabledRaw == null || enabledRaw === "" ? {} : { enabled: enabledRaw !== "0" && enabledRaw !== "false" }),
  };
}

export async function listHosts(f: HostFilter): Promise<Page<HostRecord>> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.nodeId) {
    args.push(f.nodeId);
    where.push(`node_id = $${args.length}`);
  }
  if (f.protocol) {
    args.push(f.protocol);
    where.push(`protocol = $${args.length}`);
  }
  if (typeof f.enabled === "boolean") {
    args.push(f.enabled);
    where.push(`enabled = $${args.length}`);
  }
  if (f.search) {
    // ILIKE (not LOWER(..) LIKE) so the pg_trgm GIN indexes can serve it.
    args.push(`%${f.search}%`);
    where.push(`(address ILIKE $${args.length} OR remark ILIKE $${args.length})`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const countRows = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM rel_hosts ${clause}`,
    args,
  );
  const rows = await query(
    `SELECT * FROM rel_hosts ${clause} ORDER BY updated_at DESC, id ASC
      LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, f.limit, f.offset],
  );
  return page(rows.map(toHost), Number(countRows[0]?.n ?? 0), f);
}

export interface HostUpsert {
  id: string;
  nodeId?: string | null;
  address?: string;
  port?: number;
  protocol?: string;
  remark?: string;
  enabled?: boolean;
}

/** Targeted upsert — never "read blob, mutate, write blob back". */
export function upsertHostStatement(h: HostUpsert, now = Date.now()) {
  return {
    sql: `INSERT INTO rel_hosts (id, node_id, address, port, protocol, remark, enabled, updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
          ON CONFLICT (id) DO UPDATE SET
            node_id = excluded.node_id,
            address = excluded.address,
            port = excluded.port,
            protocol = excluded.protocol,
            remark = excluded.remark,
            enabled = excluded.enabled,
            updated_at = excluded.updated_at`,
    args: [
      h.id,
      h.nodeId ?? null,
      h.address ?? "",
      Math.max(0, Math.floor(Number(h.port ?? 0))),
      h.protocol ?? "",
      h.remark ?? "",
      h.enabled ?? true,
      now,
    ],
  };
}

export function deleteHostStatement(id: string) {
  return { sql: `DELETE FROM rel_hosts WHERE id = $1`, args: [id] };
}
