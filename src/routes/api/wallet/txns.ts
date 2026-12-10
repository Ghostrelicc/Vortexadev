import { createFileRoute } from '@tanstack/react-router';
import { upstreamGetOr } from '@/lib/panel-upstream.server';

export const Route = createFileRoute('/api/wallet/txns')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        return Response.json(await upstreamGetOr(`/wallet/txns?${url.searchParams.toString()}`, request, []));
      }
    }
  }
});
