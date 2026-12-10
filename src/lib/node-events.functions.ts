// Forward node-pushed events to the Telegram admin chat.
//
// Nodes never talk to Telegram themselves — they queue events on their
// heartbeat, the panel stores them, and this server function is the only
// place a bot token is ever used.

import { createServerFn } from "@tanstack/react-start";

type Input = { token: string; chatId: string; text: string };

export const sendAdminTelegram = createServerFn({ method: "POST" })
  .inputValidator((data: Input) => {
    const token = String(data?.token ?? "").trim();
    const chatId = String(data?.chatId ?? "").trim();
    const text = String(data?.text ?? "").trim().slice(0, 3500);
    if (!token || !chatId || !text) throw new Error("token, chatId and text are required");
    return { token, chatId, text };
  })
  .handler(async ({ data }) => {
    const res = await fetch(`https://api.telegram.org/bot${data.token}/sendMessage`, {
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
