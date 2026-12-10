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

/** Upstream path prefixes the bot is allowed to reach through the panel. */
const ALLOWED = [
  "/accounts",
  "/bot",
  "/plans",
  "/settings",
  "/system",
  "/wallet",
  "/payments",
  "/referrals",
  "/support",
];

function allowed(path: string): boolean {
  return ALLOWED.some((p) => path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}?`));
}

async function proxy(request: Request, splat: string): Promise<Response> {
  const denied = requireBotToken(request);
  if (denied) return denied;

  const token = process.env["BOT_INTERNAL_TOKEN"] || "";
  const url = new URL(request.url);
  const path = `/${String(splat ?? "").replace(/^\/+/, "")}`;
  if (!allowed(path)) {
    return Response.json({ ok: false, error: `path not exposed to the bot: ${path}` }, { status: 403 });
  }

  const body = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
  let res: { status: number; body: string };
  try {
    res = await upstreamRaw(`${path}${url.search}`, {
      method: request.method,
      body,
      headers: { "x-internal-token": token },
    });
  } catch (err) {
    return Response.json(
      { ok: false, error: `panel could not reach its data store: ${(err as Error).message}` },
      { status: 502 },
    );
  }

  if (!res.body) return new Response(null, { status: res.status });
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    // Not JSON (an HTML error page, say) — relay it untouched.
    return new Response(res.body, { status: res.status, headers: { "cache-control": "no-store" } });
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
      PUT: async ({ request, params }) => proxy(request, params._splat ?? ""),
      DELETE: async ({ request, params }) => proxy(request, params._splat ?? ""),
    },
  },
});
