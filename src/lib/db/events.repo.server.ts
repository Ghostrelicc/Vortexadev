// Relational repository: fleet events.
//
// `events` is already a real table (id, node_id, kind, ts, username, service,
// reason) with an index on ts DESC — this reads it with SQL instead of
// deserialising the whole journal into JS and slicing it.

import { page, pageParams, query, type Page, type PageParams } from "@/lib/db/pool.server";

export interface EventRecord {
  id: string;
  nodeId: string;
  kind: string;
  ts: number;
  username: string | null;
  service: string | null;
  reason: string | null;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function toEvent(r: any): EventRecord {
  return {
    id: String(r.id),
    nodeId: String(r.node_id ?? ""),
    kind: String(r.kind ?? ""),
    ts: Number(r.ts ?? 0),
    username: r.username == null ? null : String(r.username),
    service: r.service == null ? null : String(r.service),
    reason: r.reason == null ? null : String(r.reason),
  };
}

export interface EventFilter extends PageParams {
  nodeId?: string;
  kind?: string;
  since?: number;
}

export function eventFilter(url: URL): EventFilter {
  const base = pageParams(url);
  const nodeId = (url.searchParams.get("nodeId") ?? "").trim();
  const kind = (url.searchParams.get("kind") ?? "").trim();
  const since = Number(url.searchParams.get("since"));
  return {
    ...base,
    ...(nodeId ? { nodeId } : {}),
    ...(kind ? { kind } : {}),
    ...(Number.isFinite(since) && since > 0 ? { since } : {}),
  };
}

export async function listEvents(f: EventFilter): Promise<Page<EventRecord>> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.nodeId) {
    args.push(f.nodeId);
    where.push(`node_id = $${args.length}`);
  }
  if (f.kind) {
    args.push(f.kind);
    where.push(`kind = $${args.length}`);
  }
  if (f.since) {
    args.push(f.since);
    where.push(`ts >= $${args.length}`);
  }
  if (f.search) {
    args.push(`%${f.search}%`);
    where.push(`(COALESCE(username,'') ILIKE $${args.length} OR COALESCE(reason,'') ILIKE $${args.length})`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const countRows = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM events ${clause}`,
    args,
  );
  const rows = await query(
    `SELECT * FROM events ${clause} ORDER BY ts DESC
      LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, f.limit, f.offset],
  );
  return page(rows.map(toEvent), Number(countRows[0]?.n ?? 0), f);
}
