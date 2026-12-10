// Forward node-pushed events to the Telegram admin chat.
//
// Nodes never talk to Telegram themselves — they queue events on their
// heartbeat, the panel stores them, and this server function is the only
// place a bot token is ever used.

import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

type Input = { chatId: string; text: string };

export const sendAdminTelegram = createServerFn({ method: "POST" })
  .validator((data: Input) => {
    const chatId = String(data?.chatId ?? "").trim();
    const text = String(data?.text ?? "").trim().slice(0, 3500);
    if (!/^-?\d{1,20}$/.test(chatId) || !text) throw new Error("Valid chat ID and message are required");
    return { chatId, text };
  })
  .handler(async ({ data }) => {
    const { requireAdmin, internalAuthToken } = await import("@/lib/panel-security");
    const denied = requireAdmin(getRequest());
    if (denied) throw denied;
    const { upstreamRaw } = await import("@/lib/panel-upstream.server");
    const settings = await upstreamRaw("/bot", { headers: { "x-internal-token": internalAuthToken() } });
    if (settings.status !== 200) return { ok: false, error: "Bot settings unavailable" };
    const bot = JSON.parse(settings.body) as { enabled?: boolean; token?: string };
    if (!bot.enabled || !bot.token || !/^\d+:[a-zA-Z0-9_-]+$/.test(bot.token)) {
      return { ok: false, error: "Bot is not configured" };
    }
    const res = await fetch(`https://api.telegram.org/bot${bot.token}/sendMessage`, {
      signal: AbortSignal.timeout(5000),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: data.chatId,
        text: data.text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!res.ok || body.ok === false) {
      return { ok: false, error: body.description || `telegram ${res.status}` };
    }
    return { ok: true };
  });
