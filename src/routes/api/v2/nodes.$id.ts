import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { assertRelationalDb, pageParams } from "@/lib/db/pool.server";
import { getNode } from "@/lib/db/nodes.repo.server";
import { findSyncNode } from "@/lib/node-sync.server";
import { nodeUsage, rangeParams } from "@/lib/db/traffic.repo.server";

// Phase 2 — one node, not the whole fleet snapshot.
//
//   GET /api/v2/nodes/:id             → the node row
//   GET /api/v2/nodes/:id?usage=1     → + paginated hourly usage buckets
export const Route = createFileRoute("/api/v2/nodes/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const unavailable = assertRelationalDb();
        if (unavailable) return unavailable;

        const id = String(params.id ?? "").trim();
        let node = await getNode(id);
        if (!node) {
          const canonicalId = findSyncNode(id)?.id;
          if (canonicalId && canonicalId !== id) node = await getNode(canonicalId);
        }
        if (!node) {
          return Response.json({ ok: false, error: "not_found" }, { status: 404 });
        }

        const url = new URL(request.url);
        if (!url.searchParams.get("usage")) {
          return Response.json({ ok: true, node }, { headers: { "cache-control": "no-store" } });
        }

        const range = rangeParams(url, pageParams(url));
        const usage = await nodeUsage(node.id, range);
        return Response.json(
          { ok: true, node, usage },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
