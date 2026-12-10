import { requireAdmin } from "@/lib/panel-security";
import { createFileRoute } from '@tanstack/react-router';
import { upstreamGetOr } from '@/lib/panel-upstream.server';
import { flagSnapshot, role } from '@/lib/runtime-flags.server';
import { pgHealth } from '@/lib/panel-pg.server';
import { redisHealth } from '@/lib/redis.server';
import { cacheHealth } from '@/lib/panel-cache.server';
import { queueHealth } from '@/lib/queue.server';
import { schedulerHealth } from '@/lib/scheduler.server';
import { realtimeHealth } from '@/lib/realtime.server';
import { relationalDbAvailable, relationalDbError } from '@/lib/db/pool.server';
import { ingestHealth } from '@/lib/heartbeat/ingest-metrics.server';
import { feedHealth } from '@/lib/heartbeat/feed-snapshot.server';
import { timedAsync } from '@/lib/panel-timing.server';

export const Route = createFileRoute('/api/status')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        // Every health probe runs CONCURRENTLY and is timed individually, so a
        // single slow dependency (Redis, queue, upstream agent) is visible in
        // the panel-timing summary instead of silently adding to /api/status.
        const [upstream, postgres, redis, cache, queue, scheduler, realtime, heartbeatIngest, feed] =
          await Promise.all([
            timedAsync('status.upstream', () =>
              upstreamGetOr('/system/status', request, { status: 'ok', version: '2.12.3' })),
            timedAsync('status.pg', async () => pgHealth()),
            timedAsync('status.redis', async () => redisHealth()),
            timedAsync('status.cache', async () => cacheHealth()),
            timedAsync('status.queue', () => queueHealth()),
            timedAsync('status.scheduler', async () => schedulerHealth()),
            timedAsync('status.realtime', async () => realtimeHealth()),
            timedAsync('status.ingest', async () => ingestHealth()),
            timedAsync('status.feed', () => feedHealth()),
          ]);
        return Response.json({
          ...(upstream as Record<string, unknown>),
          runtime: {
            role: role(),
            flags: flagSnapshot(),
            postgres,
            redis,
            cache,
            queue,
            scheduler,
            realtime,
            heartbeatIngest,
            feed,
            relationalDb: {
              available: relationalDbAvailable(),
              lastError: relationalDbError(),
            },
          },
        }, { headers: { "cache-control": "no-store" } });
      }
    }
  }
});
