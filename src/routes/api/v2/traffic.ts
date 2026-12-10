import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { assertRelationalDb } from "@/lib/db/pool.server";
import { fleetUsageTotal, HOUR_MS } from "@/lib/db/traffic.repo.server";
import { redisGetJson, redisSetJson } from "@/lib/redis.server";

// Phase 2 + §5.6 — cache the AGGREGATE, never the document.
//
// This endpoint returns four numbers computed by SQL SUM(). The rows they came
// from are never shipped. A short Redis TTL means N admin tabs cost one query.
//
//   GET /api/v2/traffic            → today / 7d / 30d fleet totals
//   GET /api/v2/traffic?days=90    → + a custom window

const TTL_MS = 15_000;

async function windowTotal(from: number, to: number) {
  const t = await fleetUsageTotal(from, to);
  return { up: t.up, down: t.down, total: t.up + t.down };
}

export const Route = createFileRoute("/api/v2/traffic")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const unavailable = assertRelationalDb();
        if (unavailable) return unavailable;

        const url = new URL(request.url);
        const days = Math.min(400, Math.max(0, Number(url.searchParams.get("days")) || 0));
        const now = Date.now();
        const bucket = Math.floor(now / TTL_MS);
        const cacheKey = `panel:v2:traffic:${days}:${bucket}`;

        const cached = await redisGetJson<Record<string, unknown>>(cacheKey);
        if (cached) {
          return Response.json(cached, {
            headers: { "cache-control": "no-store", "x-cache": "hit" },
          });
        }

        const dayStart = now - 24 * HOUR_MS;
        const [today, week, month, custom] = await Promise.all([
          windowTotal(dayStart, now),
          windowTotal(now - 7 * 24 * HOUR_MS, now),
          windowTotal(now - 30 * 24 * HOUR_MS, now),
          days ? windowTotal(now - days * 24 * HOUR_MS, now) : Promise.resolve(null),
        ]);

        const payload = {
          ok: true,
          at: now,
          today,
          week,
          month,
          ...(custom ? { custom: { days, ...custom } } : {}),
        };
        await redisSetJson(cacheKey, payload, TTL_MS);
        return Response.json(payload, {
          headers: { "cache-control": "no-store", "x-cache": "miss" },
        });
      },
    },
  },
});
