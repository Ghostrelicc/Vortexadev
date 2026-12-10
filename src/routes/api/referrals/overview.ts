import { requireAdmin } from "@/lib/panel-security";
import { createFileRoute } from '@tanstack/react-router';
import { upstreamGetOr } from '@/lib/panel-upstream.server';

export const Route = createFileRoute('/api/referrals/overview')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const url = new URL(request.url);
        const limit = url.searchParams.get('limit') || '1000';
        return Response.json(await upstreamGetOr(`/referrals?limit=${limit}`, request, { stats: {}, topReferrers: [], logs: [], referredBy: {} }));
      }
    }
  }
});
