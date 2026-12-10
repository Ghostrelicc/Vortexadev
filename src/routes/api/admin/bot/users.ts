import { requireAdmin } from "@/lib/panel-security";
import { createFileRoute } from '@tanstack/react-router';
import { upstreamGetOr } from '@/lib/panel-upstream.server';

export const Route = createFileRoute('/api/admin/bot/users')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const url = new URL(request.url);
        const q = url.searchParams.get('q') || '';
        const limit = url.searchParams.get('limit') || '50';
        return Response.json(await upstreamGetOr(`/bot/admin/accounts?q=${encodeURIComponent(q)}&limit=${limit}`, request, { items: [], total: 0 }));
      }
    }
  }
});
