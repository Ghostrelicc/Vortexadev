import { createFileRoute } from '@tanstack/react-router';
import { upstreamGetOr } from '@/lib/panel-upstream.server';

export const Route = createFileRoute('/api/admin/bot/users/$id')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        return Response.json(await upstreamGetOr(`/bot/user/${params.id}`, request, {}));
      }
    }
  }
});
