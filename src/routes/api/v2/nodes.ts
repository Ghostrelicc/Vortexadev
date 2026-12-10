import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { assertRelationalDb } from "@/lib/db/pool.server";
import { listNodes, nodeFilter, nodeSummary } from "@/lib/db/nodes.repo.server";

// Phase 2 — resource-scoped replacement for the full-snapshot
// `GET /api/panel/state`. Always paginated (PROMPT.md §5.1/§5.2).
//
//   GET /api/v2/nodes?limit=50&offset=0&status=enabled&q=berlin
export const Route = createFileRoute("/api/v2/nodes")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const unavailable = assertRelationalDb();
        if (unavailable) return unavailable;

        const url = new URL(request.url);
        const filter = nodeFilter(url);
        const [pageResult, summary] = await Promise.all([listNodes(filter), nodeSummary()]);
        return Response.json(
          { ok: true, ...pageResult, summary },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
