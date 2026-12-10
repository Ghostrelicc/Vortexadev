import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { assertRelationalDb } from "@/lib/db/pool.server";
import { eventFilter, listEvents } from "@/lib/db/events.repo.server";

// GET /api/v2/events?limit=50&offset=0&nodeId=...&kind=ip-strike&since=...
export const Route = createFileRoute("/api/v2/events")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const unavailable = assertRelationalDb();
        if (unavailable) return unavailable;

        const filter = eventFilter(new URL(request.url));
        const pageResult = await listEvents(filter);
        return Response.json(
          { ok: true, ...pageResult },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
