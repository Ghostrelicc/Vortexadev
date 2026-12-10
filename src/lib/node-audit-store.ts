// Append-only audit log for node control-plane actions.
// Capped to keep localStorage bounded — rolls off oldest entries beyond
// MAX_ROWS or older than MAX_AGE_MS so long-running installs don't bloat
// storage. Mirrors the shape the server-side audit table will use so we
// can flip to a real backend without touching callers.

export type NodeAuditAction =
  | "node.add" | "node.update" | "node.delete" | "node.bulk"
  | "node.enable" | "node.disable" | "node.install"
  | "token.rotate" | "token.revoke"
  | "cert.issue" | "cert.rotate" | "cert.revoke"
  | "config.push" | "agent.restart"
  | "routing.change" | "benchmark.run"
  | "ca.rotate" | "audit.prune";

export type NodeAuditOutcome = "success" | "failure" | "pending";

export interface NodeAuditRow {
  id: string;
  at: number;
  nodeId: string;      // "*" for global (e.g. CA rotate)
  action: NodeAuditAction;
  actor: string;       // "admin" | telegram id | "system"
  ip: string;
  detail: string;
  outcome: NodeAuditOutcome;
  meta?: Record<string, unknown>;
}

const KEY = "grvpn.nodeAudit.v1";
const MAX_ROWS = 2000;
const MAX_AGE_MS = 90 * 24 * 60 * 60_000; // 90 days

function read(): NodeAuditRow[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as NodeAuditRow[]) : [];
  } catch { return []; }
}
function write(rows: NodeAuditRow[]) {
  try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch {}
}

function prune(rows: NodeAuditRow[]): NodeAuditRow[] {
  const cutoff = Date.now() - MAX_AGE_MS;
  let out = rows.filter((r) => r.at >= cutoff);
  if (out.length > MAX_ROWS) out = out.slice(-MAX_ROWS);
  return out;
}

export function listAudit(filter?: { nodeId?: string; action?: NodeAuditAction }): NodeAuditRow[] {
  let rows = read();
  if (filter?.nodeId) rows = rows.filter((r) => r.nodeId === filter.nodeId);
  if (filter?.action) rows = rows.filter((r) => r.action === filter.action);
  return rows.sort((a, b) => b.at - a.at);
}

export interface AuditQuery {
  search?: string;
  action?: NodeAuditAction;
  outcome?: NodeAuditOutcome;
  actor?: string;
  nodeId?: string;
  page?: number;
  pageSize?: number;
}

/** Filterable + paginated query over the audit trail, used by the Logs page
 * so a large history stays fast and easy to search. */
export function queryAudit(q: AuditQuery = {}): { rows: NodeAuditRow[]; total: number; page: number; pageSize: number } {
  let rows = read().sort((a, b) => b.at - a.at);
  if (q.nodeId) rows = rows.filter((r) => r.nodeId === q.nodeId);
  if (q.action) rows = rows.filter((r) => r.action === q.action);
  if (q.outcome) rows = rows.filter((r) => r.outcome === q.outcome);
  if (q.actor) rows = rows.filter((r) => r.actor === q.actor);
  if (q.search) {
    const s = q.search.toLowerCase();
    rows = rows.filter((r) =>
      r.detail.toLowerCase().includes(s) ||
      r.action.toLowerCase().includes(s) ||
      r.actor.toLowerCase().includes(s) ||
      r.nodeId.toLowerCase().includes(s),
    );
  }
  const total = rows.length;
  const pageSize = q.pageSize ?? 25;
  const page = Math.max(1, q.page ?? 1);
  const start = (page - 1) * pageSize;
  return { rows: rows.slice(start, start + pageSize), total, page, pageSize };
}

export function recordAudit(row: Omit<NodeAuditRow, "id" | "at" | "ip" | "outcome"> & { ip?: string; outcome?: NodeAuditOutcome }) {
  const rows = read();
  const entry: NodeAuditRow = {
    id: `au_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    at: Date.now(),
    ip: row.ip ?? (typeof window !== "undefined" ? "panel" : "system"),
    nodeId: row.nodeId,
    action: row.action,
    actor: row.actor,
    detail: row.detail,
    outcome: row.outcome ?? "success",
    meta: row.meta,
  };
  rows.push(entry);
  write(prune(rows));
  return entry;
}

export function clearAudit(filter?: { nodeId?: string; olderThanDays?: number }) {
  let rows = read();
  if (filter?.olderThanDays != null) {
    const cutoff = Date.now() - filter.olderThanDays * 24 * 60 * 60_000;
    rows = rows.filter((r) => r.at >= cutoff);
  } else if (filter?.nodeId) {
    rows = rows.filter((r) => r.nodeId !== filter.nodeId);
  } else {
    rows = [];
  }
  write(rows);
  recordAudit({
    nodeId: filter?.nodeId ?? "*",
    action: "audit.prune",
    actor: "admin",
    detail: filter?.olderThanDays != null
      ? `Pruned entries older than ${filter.olderThanDays}d`
      : filter?.nodeId ? `Cleared audit for ${filter.nodeId}` : "Cleared all audit rows",
  });
  return read();
}

export const AUDIT_LIMITS = { MAX_ROWS, MAX_AGE_MS };
