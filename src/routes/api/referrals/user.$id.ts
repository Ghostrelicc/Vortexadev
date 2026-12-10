import { createFileRoute } from '@tanstack/react-router';
import { upstreamGetOr } from '@/lib/panel-upstream.server';

export const Route = createFileRoute('/api/referrals/user/$id')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        return Response.json(await upstreamGetOr(`/referrals/user/${params.id}`, request, {}));
      }
    }
  }
});
