import { createFileRoute } from '@tanstack/react-router';
import { redactProfileSecrets } from "@/lib/node-configs";
import { redactNodeSecrets } from "@/lib/node-secret-vault.server";
import { requireAdmin } from '@/lib/panel-security';
import { kvGet } from '@/lib/panel-store.server';
import { recordTiming } from '@/lib/panel-timing.server';

/** Batched KV read.
 *
 *  Each panel store used to poll its own key, so a single dashboard tick fired
 *  a dozen independent /api/panel/kv/<key> requests. The server answers each in
 *  a few ms, but every one pays a full HTTPS round trip through the CDN (~600 ms
 *  observed) and the browser only runs ~6 per origin in parallel. One request
 *  for N keys collapses that to a single round trip.
 *
 *  ETag support lets the (very common) unchanged answer come back as a 304 with
 *  no body at all. */
export const Route = createFileRoute('/api/panel/kv-batch')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const t0 = Date.now();
        const denied = requireAdmin(request);
        if (denied) return denied;

        const url = new URL(request.url);
        const keys = [
          ...new Set(
            (url.searchParams.get('keys') ?? '')
              .split(',')
              .map((k) => k.trim())
              .filter(Boolean)
              .slice(0, 64),
          ),
        ];

        const values: Record<string, unknown> = {};
        for (const key of keys) values[key] = kvGet(`panel:kv:${key}`) ?? null;

        if (keys.includes("nodes.v1")) values["nodes.v1"] = redactNodeSecrets(values["nodes.v1"]);
        if (keys.includes("nodeConfigs.v1")) values["nodeConfigs.v1"] = redactProfileSecrets(values["nodeConfigs.v1"]);
        const body = JSON.stringify({ ok: true, values });
        const etag = `W/"${hash(body)}"`;
        const headers = {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          etag,
        };
        recordTiming('panel.kv.batch', Date.now() - t0);
        if (request.headers.get('if-none-match') === etag) {
          return new Response(null, { status: 304, headers });
        }
        return new Response(body, { headers });
      },
    },
  },
});

/** Cheap, stable, non-cryptographic digest (FNV-1a) — only used to detect
 *  "same bytes as last time" for conditional requests. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + s.length.toString(36);
}
