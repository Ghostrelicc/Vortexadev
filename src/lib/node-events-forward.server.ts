// Node events -> admin Telegram, sent by the panel server.
//
// This used to be done by every open admin browser (deduped per browser), so
// alerts were missed when nobody was logged in and sent twice with two admins.

import { kvGet, kvPut } from "@/lib/panel-store.server";

const STATE_KEY = "nodeEventsForwarded.v1";
/** Never forward events older than this (e.g. after a long outage). */
export const FORWARD_MAX_AGE_MS = 30 * 60_000;
const KEEP_IDS = 600;

const LABELS: Record<string, string> = {
  "service.down": "Service down",
  "service.up": "Service recovered",
  "user.expired": "Account expired",
  "user.quota": "Quota exhausted",
  "user.daily-quota": "Daily quota hit",
  "user.removed": "Account removed",
  "disk.pressure": "Disk pressure",
  "node.online": "Node connected",
};

export interface ForwardableEvent {
  id: string;
  nodeId: string;
  kind: string;
  ts: number;
  user?: string;
  service?: string;
  reason?: string;
}

const esc = (s: string) => s.replace(/[<>&]/g, (c) => (c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&amp;"));

/** Pure: which events are new, and the Telegram text for them. */
export function pickEventsToForward(
  events: ForwardableEvent[],
  sent: Set<string>,
  now: number,
): { fresh: ForwardableEvent[]; text: string } {
  const fresh = events.filter((e) => e?.id && !sent.has(e.id) && now - Number(e.ts) < FORWARD_MAX_AGE_MS);
  const lines = fresh.map((e) => {
    const label = LABELS[e.kind] ?? e.kind;
    const who = e.user ? ` · ${e.user}` : e.service ? ` · ${e.service}` : "";
    return `• <b>${esc(label)}</b> — ${esc(e.nodeId)}${esc(who)}${e.reason ? ` (${esc(e.reason)})` : ""}`;
  });
  return { fresh, text: lines.length ? `🖧 <b>Node events</b>\n${lines.join("\n")}` : "" };
}

interface BotSettings { enabled?: boolean; token?: string; adminChatId?: string; logChatId?: string }

export async function forwardNodeEvents(
  bot: BotSettings | null | undefined,
  send: (token: string, chat: string, text: string) => Promise<boolean>,
): Promise<number> {
  const { readNodeEvents } = await import("@/lib/heartbeat/feed-snapshot.server");
  const raw = kvGet(STATE_KEY) as { ids?: string[] } | null;
  const ids = Array.isArray(raw?.ids) ? raw!.ids : [];
  const sent = new Set(ids);
  const { fresh, text } = pickEventsToForward(readNodeEvents() as ForwardableEvent[], sent, Date.now());
  if (!fresh.length) return 0;
  // Mark first: a Telegram outage must not re-send the same batch every tick.
  kvPut(STATE_KEY, { ids: [...ids, ...fresh.map((e) => e.id)].slice(-KEEP_IDS) });
  const chat = String(bot?.logChatId || bot?.adminChatId || "").trim();
  if (!bot?.enabled || !bot.token || !chat) return 0;
  // Telegram caps a message at 4096 chars.
  await send(bot.token, chat, text.slice(0, 3500));
  return fresh.length;
}
