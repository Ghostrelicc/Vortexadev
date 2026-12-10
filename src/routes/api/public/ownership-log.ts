import { requireAdmin } from "@/lib/panel-security";
import { createFileRoute } from "@tanstack/react-router";

/** Item #1b diagnostics endpoint.
 *
 *  GET /api/public/ownership-log?node=local-01&limit=50
 *
 *  Returns the recent beat / master-usage ownership decisions plus a verdict
 *  saying whether BOTH measurers actually credited the node in the window.
 *  Read-only, no PII, no secrets. */
export const Route = createFileRoute("/api/public/ownership-log")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const url = new URL(request.url);
        const nodeId = (url.searchParams.get("node") || "local-01").trim();
        const limit = Math.max(1, Math.min(400, Number(url.searchParams.get("limit") || 100)));
        const windowMs = Math.max(
          60_000,
          Math.min(6 * 60 * 60_000, Number(url.searchParams.get("windowMs") || 600_000)),
        );
        const { readOwnershipLog, summarizeOwnership } = await import(
          "@/lib/heartbeat/ownership-log.server"
        );
        return Response.json({
          ok: true,
          summary: summarizeOwnership(nodeId, windowMs),
          events: readOwnershipLog(nodeId, limit),
        });
      },
    },
  },
});
