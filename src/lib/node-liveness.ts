import { rpcFetch } from "@/lib/rpc-gate";
// Active liveness recovery for nodes.
//
// The panel never polls a healthy node — nodes push heartbeats. But when a
// node goes quiet past the grace window we do NOT immediately declare it
// dead: we reach out once over the TLS-pinned RPC channel.
//
//   probe ok  → node reachable, only its heartbeat loop died → restart it
//   probe fail → node truly unreachable → mark offline
//
// Both calls go through /api/public/node-rpc so cert pinning + HMAC signing
// still apply.

import type { NodeRow } from "./nodes-store";

export type ProbeResult = {
  reachable: boolean;
  detail: string;
  services?: Record<string, boolean>;
};

async function rpc(row: NodeRow, method: string, timeoutMs: number) {
  const host = row.panelDomain || row.ip;
  if (!host || !row.agentPort) throw new Error("missing panelDomain / agentPort");
  const res = await rpcFetch("/api/public/node-rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      nodeId: row.id,
      host,
      port: row.agentPort,
      bearer: row.bearerSecret || undefined,
      method,
      payload: { nodeId: row.id },
      timeoutMs,
    }),
  });
  const j = (await res.json().catch(() => ({}))) as {
    ok?: boolean; error?: string; status?: number; node?: unknown;
  };
  if (!res.ok || !j.ok) throw new Error(j.error || `HTTP ${j.status ?? res.status}`);
  return j.node;
}

/** Cheap reachability check — does the agent answer at all?
 *  Retried: a single 8s timeout on a busy node is not evidence of death. */
export async function probeNode(row: NodeRow): Promise<ProbeResult> {
  if (row.isMaster) return { reachable: true, detail: "master (in-process)" };
  let last = "unreachable";
  for (const timeout of [10000, 15000]) {
    try {
      const node = (await rpc(row, "ping", timeout)) as { services?: Record<string, boolean> } | null;
      return {
        reachable: true,
        detail: "agent answered probe",
        services: node && typeof node === "object" ? node.services : undefined,
      };
    } catch (e) {
      last = (e as Error).message || "unreachable";
    }
  }
  return { reachable: false, detail: last };
}

/** Recovery: restart every service plane + the agent itself. */
export async function restartNodeRemote(row: NodeRow): Promise<{ ok: boolean; detail: string }> {
  if (row.isMaster) return { ok: false, detail: "master cannot be restarted remotely" };
  try {
    const node = (await rpc(row, "node.restart", 20000)) as { restarted?: string[] } | null;
    const list = node && Array.isArray(node.restarted) ? node.restarted.join(", ") : "";
    return { ok: true, detail: list ? `restarted: ${list} + agent` : "restart signalled" };
  } catch (e) {
    return { ok: false, detail: (e as Error).message || "restart failed" };
  }
}
