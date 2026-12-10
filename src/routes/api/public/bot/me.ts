import { createFileRoute } from "@tanstack/react-router";
import { botAccountsFor, requireBotToken } from "@/lib/bot-api.server";

// GET /api/public/bot/me?telegramId=123  → that user's accounts, UUID-keyed.
export const Route = createFileRoute("/api/public/bot/me")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireBotToken(request);
        if (denied) return denied;

        const telegramId = (new URL(request.url).searchParams.get("telegramId") ?? "").trim();
        if (!/^\d{1,20}$/.test(telegramId)) {
          return Response.json({ ok: false, error: "telegramId required" }, { status: 400 });
        }

        const accounts = await botAccountsFor(telegramId, request);
        return Response.json(
          { ok: true, telegramId, accounts },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
