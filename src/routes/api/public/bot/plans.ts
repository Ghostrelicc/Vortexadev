import { createFileRoute } from "@tanstack/react-router";
import { botPlans, requireBotToken } from "@/lib/bot-api.server";

// GET /api/public/bot/plans → plans a user can buy or renew into.
export const Route = createFileRoute("/api/public/bot/plans")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireBotToken(request);
        if (denied) return denied;

        const plans = (await botPlans(request)).map((p) => ({
          id: p.id,
          name: p.name,
          mode: p.mode,
          priceCents: p.priceCents,
          priceUsdCents: p.priceUsdCents ?? null,
          pricePkrCents: p.pricePkrCents ?? null,
          durationDays: p.durationDays,
          quotaGb: p.quotaGb,
          ipLimit: p.ipLimit,
          protocol: p.protocol || "",
        }));
        return Response.json(
          { ok: true, plans },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
