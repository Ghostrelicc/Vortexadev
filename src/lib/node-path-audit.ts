// Per-node client-path audit.
//
// The node agent (>= 2.9.0) exposes `net.paths`, which checks every path in
// CLIENT_PATH_TABLE against that box's live nginx: is there a location, does
// it resolve to a listening upstream, and does it answer with something other
// than an HTML error page. A path that falls through is exactly the failure a
// customer sees as "unexpected response version. Expecting 0 but actually 111".
//
// The panel polls this so drift shows up as a badge instead of a support ticket.

import { nodeRpc, type NodeRow } from "@/lib/nodes-store";
import { CLIENT_PATH_TABLE, pathsForMode, type XhttpMode } from "@/lib/client-paths";

export type PathStatus = "ok" | "missing" | "unmapped" | "down" | "unreachable" | "fallthrough";

export type PathResult = {
  path: string;
  transport: string;
  mode: string;
  protocol: string;
  status: PathStatus;
  detail: string;
};

export type PathAudit = {
  ok: boolean;
  host: string;
  failed: number;
  total: number;
  paths: PathResult[];
  checkedAt: number;
  /** Set when the node could not run the audit at all (old agent, offline). */
  error?: string;
};

const inFlight = new Map<string, Promise<PathAudit>>();

export async function runNodePathAudit(row: NodeRow, host = ""): Promise<PathAudit> {
  const running = inFlight.get(row.id);
  if (running) return running;
  const p = (async (): Promise<PathAudit> => {
    const res = await nodeRpc(row, "net.paths", { host }, { timeoutMs: 45_000 });
    if (!res.ok) {
      return {
        ok: false, host, failed: 0, total: CLIENT_PATH_TABLE.length,
        paths: [], checkedAt: Date.now(),
        error: /unknown|not found|unsupported/i.test(res.detail)
          ? "This node's agent is too old for the path audit — update it."
          : res.detail,
      };
    }
    const d = (res.data ?? {}) as Partial<PathAudit>;
    const paths = Array.isArray(d.paths) ? (d.paths as PathResult[]) : [];
    const failed = paths.filter((x) => x.status !== "ok").length;
    return {
      ok: failed === 0,
      host: String(d.host ?? host),
      failed,
      total: Number(d.total ?? paths.length),
      paths,
      checkedAt: Date.now(),
    };
  })().finally(() => inFlight.delete(row.id));
  inFlight.set(row.id, p);
  return p;
}

/** Paths that did NOT resolve, keyed for quick lookup. */
export function failedPaths(audit: PathAudit | undefined): Set<string> {
  return new Set((audit?.paths ?? []).filter((p) => p.status !== "ok").map((p) => p.path));
}

/**
 * A CDN entry may only advertise an xHTTP mode when the node behind it is
 * confirmed to serve that mode's paths. Otherwise the panel hands a client a
 * profile for a mode the edge does not really forward — the same failure,
 * one hop further out.
 */
export function cdnModeDrift(
  modes: readonly string[] | undefined,
  originNodeIds: readonly string[] | undefined,
  auditsByNode: Record<string, PathAudit | undefined>,
): { mode: XhttpMode; nodeId: string; paths: string[] }[] {
  const out: { mode: XhttpMode; nodeId: string; paths: string[] }[] = [];
  for (const raw of modes ?? []) {
    const mode = raw as XhttpMode;
    const want = pathsForMode(mode);
    if (!want.length) continue;
    for (const nodeId of originNodeIds ?? []) {
      const audit = auditsByNode[nodeId];
      if (!audit || audit.error || !audit.paths.length) continue; // unknown ≠ broken
      const bad = failedPaths(audit);
      const broken = want.filter((p) => bad.has(p));
      if (broken.length) out.push({ mode, nodeId, paths: broken });
    }
  }
  return out;
}

/** Ask a node to repair structural client-path drift (re-render + reload).
 *  Same routine the node's own watchdog runs, triggered on demand. */
export async function healNodePaths(
  row: NodeRow,
  force = true,
): Promise<{ ok: boolean; healed: boolean; drift: string[]; detail: string }> {
  const res = await nodeRpc(row, "net.paths.heal", { force }, { timeoutMs: 180_000 });
  if (!res.ok) {
    return {
      ok: false, healed: false, drift: [],
      detail: /unknown|not found|unsupported/i.test(res.detail)
        ? "This node's agent is too old to self-repair paths — update it first."
        : res.detail,
    };
  }
  const d = (res.data ?? {}) as { ok?: boolean; healed?: boolean; drift?: string[]; error?: string };
  return {
    ok: Boolean(d.ok),
    healed: Boolean(d.healed),
    drift: Array.isArray(d.drift) ? d.drift : [],
    detail: d.error ? String(d.error) : d.healed ? "Config re-rendered; paths now match the panel." : "No structural path drift found.",
  };
}
