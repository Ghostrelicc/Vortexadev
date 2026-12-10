import { requireAdmin } from "@/lib/panel-security";
import { createFileRoute } from '@tanstack/react-router';
import { upstreamGetOr } from '@/lib/panel-upstream.server';

export const Route = createFileRoute('/api/admin/bot/users/$id')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        if (!/^\d{1,20}$/.test(params.id)) return Response.json({ error: "Invalid Telegram ID" }, { status: 400 });
        return Response.json(await upstreamGetOr(`/bot/user/${params.id}`, request, {}));
      }
    }
  }
});
