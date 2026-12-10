import { requireAdmin } from "@/lib/panel-security";
import { createFileRoute } from '@tanstack/react-router';
import { upstreamGetOr } from '@/lib/panel-upstream.server';

export const Route = createFileRoute('/api/admin/users')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        // Bot users come from the bot_users table (/admin/bot-users), NOT from
        // /accounts. Reading /accounts returned VPN accounts with no linked
        // Telegram identity, which rendered as "User null" / "Invalid Date".
        const url = new URL(request.url);
        const q = url.searchParams.get('q') || '';
        const limit = url.searchParams.get('limit') || '50';
        const search = new URLSearchParams({ q, limit });
        const rows = await upstreamGetOr<any[]>(`/admin/bot-users?${search.toString()}`, request, []);
        // Defence in depth: drop anything without a Telegram id even if an
        // older backend build answers this path from /accounts.
        const safe = Array.isArray(rows)
          ? rows.filter((r) => String(r?.telegramId ?? r?.telegram_id ?? '').trim() !== '')
          : [];
        return Response.json(safe);
      }
    }
  }
});
