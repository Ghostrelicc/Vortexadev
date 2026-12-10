import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { assertRelationalDb } from "@/lib/db/pool.server";
import { hostFilter, listHosts } from "@/lib/db/hosts.repo.server";

// GET /api/v2/hosts?limit=50&offset=0&nodeId=...&protocol=vless&enabled=1&q=de
export const Route = createFileRoute("/api/v2/hosts")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const unavailable = assertRelationalDb();
        if (unavailable) return unavailable;

        const filter = hostFilter(new URL(request.url));
        const pageResult = await listHosts(filter);
        return Response.json(
          { ok: true, ...pageResult },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
