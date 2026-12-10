import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { assertRelationalDb, pageParams } from "@/lib/db/pool.server";
import { listUsers, userFilter, userSummary } from "@/lib/db/users.repo.server";
import { rangeParams, userUsage } from "@/lib/db/traffic.repo.server";

// GET /api/v2/users?limit=50&offset=0&sort=usage&status=active&q=bob
// GET /api/v2/users?username=bob&usage=1&days=30   → that user's hourly series
export const Route = createFileRoute("/api/v2/users")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const unavailable = assertRelationalDb();
        if (unavailable) return unavailable;

        const url = new URL(request.url);
        const username = (url.searchParams.get("username") ?? "").trim();
        if (username && url.searchParams.get("usage")) {
          const range = rangeParams(url, pageParams(url));
          return Response.json(
            { ok: true, username, ...(await userUsage(username, range)) },
            { headers: { "cache-control": "no-store" } },
          );
        }

        const filter = userFilter(url);
        const [pageResult, summary] = await Promise.all([listUsers(filter), userSummary()]);
        return Response.json(
          { ok: true, ...pageResult, summary },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
