import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  botAccountOwnedBy,
  botPlans,
  requireBotToken,
} from "@/lib/bot-api.server";
import { upstreamGetOr } from "@/lib/panel-upstream.server";

const Body = z.object({
  telegramId: z.string().regex(/^\d{1,20}$/),
  planId: z.string().min(1).max(64),
  /** Omit to buy a NEW account; pass it to renew an existing one. */
  accountUuid: z.string().min(1).max(64).optional(),
  qty: z.number().int().min(1).max(10).optional(),
});

// POST /api/public/bot/renew → buy or renew a plan for a Telegram user.
// The bot never mutates accounts itself: it asks the panel, the panel owns the
// rules. Renewals are matched by Account UUID, never by username.
export const Route = createFileRoute("/api/public/bot/renew")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = requireBotToken(request);
        if (denied) return denied;

        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return Response.json({ ok: false, error: "invalid request body" }, { status: 400 });
        }
        const { telegramId, planId, accountUuid, qty = 1 } = parsed.data;

        const plan = (await botPlans(request)).find((p) => p.id === planId);
        if (!plan) {
          return Response.json({ ok: false, error: "unknown or inactive plan" }, { status: 404 });
        }

        if (accountUuid) {
          const owned = await botAccountOwnedBy(telegramId, accountUuid, request);
          if (!owned) {
            return Response.json({ ok: false, error: "account not found" }, { status: 404 });
          }
        }

        const result = await upstreamGetOr<{ ok?: boolean; id?: number; error?: string }>(
          "/wallet/prepaid/request",
          request,
          { ok: false, error: "panel could not record the request" },
          {
            method: "POST",
            body: JSON.stringify({
              telegramId,
              planId,
              qty,
              note: accountUuid ? `renew:${accountUuid}` : "new account",
            }),
          },
        );
        if (!result.ok) {
          return Response.json(
            { ok: false, error: result.error || "request failed" },
            { status: 502 },
          );
        }

        return Response.json({
          ok: true,
          requestId: result.id ?? null,
          accountUuid: accountUuid ?? null,
          plan: { id: plan.id, name: plan.name, durationDays: plan.durationDays, quotaGb: plan.quotaGb },
        });
      },
    },
  },
});
