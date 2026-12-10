// GET /api/nodes/<id>/speed-history — server-recorded speed + users-online
// buckets for one node (or "__fleet__" for the whole fleet). Admin-only.
import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";

export const Route = createFileRoute("/api/nodes/$id/speed-history")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const { readSpeedViewCached, readSpeedSince } = await import("@/lib/speed-history.server");
        const url = new URL(request.url);
        // Incremental mode: only rows the browser does not have yet.
        const sinceRaw = url.searchParams.get("since");
        if (sinceRaw !== null) {
          const since = Math.max(0, Number(sinceRaw) || 0);
          let sid = params.id;
          let rows = readSpeedSince(sid, since);
          if (!rows.length && sid !== "__fleet__") {
            try {
              const { canonicalNodeId } = await import("@/lib/heartbeat/node-alias.server");
              const canon = canonicalNodeId(sid);
              if (canon && canon !== sid) { sid = canon; rows = readSpeedSince(sid, since); }
            } catch { /* alias table unavailable */ }
          }
          return Response.json({ ok: true, id: sid, rows }, { headers: { "cache-control": "no-store" } });
        }
        const raw = url.searchParams.get("range") ?? "daily";
        const view = (["daily", "weekly", "monthly", "all", "hourly"].includes(raw) ? raw : "daily") as
          "daily" | "weekly" | "monthly" | "all" | "hourly";
        let id = params.id;
        let rows = readSpeedViewCached(id, view);
        if (!rows.length && id !== "__fleet__") {
          try {
            const { canonicalNodeId } = await import("@/lib/heartbeat/node-alias.server");
            const canon = canonicalNodeId(id);
            if (canon && canon !== id) { id = canon; rows = readSpeedViewCached(id, view); }
          } catch { /* alias table unavailable */ }
        }
        return Response.json({ ok: true, id, buckets: rows }, { headers: { "cache-control": "private, max-age=30" } });
      },
    },
  },
});
