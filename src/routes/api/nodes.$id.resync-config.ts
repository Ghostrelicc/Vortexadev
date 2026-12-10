import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { findSyncNode } from "@/lib/node-sync.server";
import { nodeRpc, type NodeRow } from "@/lib/nodes-store";

export const Route = createFileRoute("/api/nodes/$id/resync-config")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const body = (await request.json().catch(() => ({}))) as { node?: Partial<NodeRow> };
        const stored = findSyncNode(params.id);
        const merged = { ...(stored ?? {}), ...(body.node ?? {}) } as NodeRow;
        if (!merged.id) merged.id = params.id;
        if (!merged.id || (!merged.panelDomain && !merged.vpnDomain && !merged.ip) || !merged.agentPort) {
          return Response.json({ ok: false, detail: "unknown node or missing host / agentPort" }, { status: 404 });
        }
        const res = await nodeRpc(merged, "node.resync_config", {}, { timeoutMs: 120_000 });
        return Response.json({ ok: res.ok, detail: res.detail, steps: res.data?.steps ?? res.data?.node?.steps ?? undefined });
      },
    },
  },
});
