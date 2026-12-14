// The bot's ONLY door into panel data.
//
// Before this route the Telegram bot spoke straight to the upstream account
// store while the panel served its own numbers from the heartbeat ledger, so
// the same account could report two different usage totals depending on where
// you looked. The bot now points at the panel (`PANEL_URL`) and every call it
// makes lands here: the panel performs the upstream hop itself, then rewrites
// every usage/presence field with the fleet-measured value before answering.
// One source of truth, one set of numbers, for panel, bot and nodes alike.
//
// Auth: server-to-server with BOT_INTERNAL_TOKEN (`x-internal-token`), the
// same secret the upstream API already trusts for internal hops. Fails CLOSED
// when the secret is unset — see requireBotToken.

import { createFileRoute } from "@tanstack/react-router";
import { overlayAuthoritativeUsage, requireBotToken } from "@/lib/bot-api.server";
import { upstreamRaw } from "@/lib/panel-upstream.server";

const ROUTES: Record<string, RegExp[]> = {
  GET: [
    /^\/(?:bot|plans|settings|users|payments|logs)$/,
    /^\/accounts\/[\w-]+\/(?:detail|traffic|subscription\/hits)$/,
    /^\/bot\/(?:catalog|support-mode|accounts\/\d+|wallet\/\d+)$/,
    /^\/bot\/(?:user\/\d+\/block-status|users\/\d+\/prefs)$/,
    /^\/bot\/admin\/(?:stats|accounts|live|search|users\/\d+\/activity)$/,
    /^\/bot\/admin\/accounts\/[\w-]+$/,
    /^\/bot\/admin\/purchased-accounts(?:\/pay-[\w-]{1,32})?$/,
    /^\/system\/(?:status|totals|traffic)$/,
    /^\/support\/mute\/\d+$/,
  ],
  POST: [
    /^\/gift-codes\/redeem$/,
    /^\/bot\/(?:chat-event|trial|user\/(?:start|currency)|ip-appeal\/[\w-]+)$/,
    /^\/bot\/order(?:\/(?:screenshot|pay-(?:points|money|mixed|prepaid)))?$/,
    /^\/bot\/wallet\/(?:prepaid-request|topup-proof|topup-request|(?:prepaid|topup)\/\d+\/decide)$/,
    /^\/bot\/admin\/(?:verify|broadcast|backup\/(?:now|restore-from-path))$/,
    /^\/bot\/admin\/(?:accounts|purchased-accounts\/pay-[\w-]{1,32})$/,
    /^\/bot\/purchased-accounts\/pay-[\w-]{1,32}\/appeal$/,
    /^\/bot\/admin\/accounts\/[\w-]+\/(?:extend|lock|unlock|reset-traffic|torrent|unlock-sites)$/,
    /^\/payments\/[\w-]+\/(?:approve|reject)$/,
    /^\/support\/(?:append|mute|register)$/,
    /^\/system\/(?:repair|restart\/(?:xray|nginx|zivpn|autoscript-agent))$/,
    /^\/users\/\d+\/reset-trial$/,
  ],
  PATCH: [/^\/(?:accounts\/[\w-]+|users\/\d+\/points)$/],
  DELETE: [/^\/bot\/admin\/accounts\/[\w-]+$/],
};

export function isBotRoute(method: string, path: string): boolean {
  return ROUTES[method]?.some((route) => route.test(path)) ?? false;
}

async function proxy(request: Request, splat: string): Promise<Response> {
  const denied = requireBotToken(request);
  if (denied) return denied;

  const token = process.env["BOT_INTERNAL_TOKEN"] || "";
  const url = new URL(request.url);
  const path = `/${splat}`;
  if (!isBotRoute(request.method, path)) {
    return Response.json({ ok: false, error: "This operation is unavailable in the bot." }, { status: 403 });
  }

  const body = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
  let res: { status: number; body: string };
  try {
    res = await upstreamRaw(`${path}${url.search}`, {
      method: request.method,
      timeoutMs: path === "/bot/admin/backup/now" ? 145_000
        : path === "/bot/order/screenshot" || path === "/bot/admin/accounts" ? 35_000
          : undefined,
      body,
      headers: { "x-internal-token": token },
    });
  } catch {
    return Response.json(
      { ok: false, error: "The panel is temporarily unavailable." },
      { status: 502 },
    );
  }

  if (!res.body) return new Response(null, { status: res.status });
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    return Response.json({ ok: false, error: "The panel returned an invalid response." }, { status: 502 });
  }
  return Response.json(overlayAuthoritativeUsage(parsed), {
    status: res.status,
    headers: { "cache-control": "no-store" },
  });
}

export const Route = createFileRoute("/api/public/bot/api/$")({
  server: {
    handlers: {
      GET: async ({ request, params }) => proxy(request, params._splat ?? ""),
      POST: async ({ request, params }) => proxy(request, params._splat ?? ""),
      PATCH: async ({ request, params }) => proxy(request, params._splat ?? ""),
      DELETE: async ({ request, params }) => proxy(request, params._splat ?? ""),
    },
  },
});
