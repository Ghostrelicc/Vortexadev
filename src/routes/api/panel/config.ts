// PROMPT-CONFIG-SPLIT.md §3.1 — the Tier A ("config") endpoint.
//
//   GET  /api/panel/config            → { entries, revs } for config keys only
//   GET  /api/panel/config?revs=1     → { revs } (tiny, safety-net poll)
//   GET  /api/panel/config?keys=a,b   → only those config keys
//   PUT  /api/panel/config            → { entries, removed }, config keys only
//
// Deliberately separate from /api/v2/panel-state: a Tier B write (node alerts,
// speed history) must never make a tab re-fetch config, and vice versa. Every
// successful PUT publishes a `config.changed` patch on the realtime channel so
// other tabs refresh that one domain instead of waiting for a poll.

import { createFileRoute } from '@tanstack/react-router';
import { requireAdmin } from '@/lib/panel-security';
import { recordTiming } from '@/lib/panel-timing.server';
import { panelShuttingDown } from '@/lib/panel-store.server';
import { listRevs, loadEntries, saveEntries } from '@/lib/db/panel-state.repo.server';
import { CONFIG_KEYS, configDomainOf, isConfigKey } from '@/lib/panel-config-keys';
import { publishRealtime } from '@/lib/realtime.server';

const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function onlyConfig(revs: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of CONFIG_KEYS) if (revs[k] !== undefined) out[k] = revs[k]!;
  return out;
}

export const Route = createFileRoute('/api/panel/config')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const t0 = Date.now();
        const url = new URL(request.url);

        if (url.searchParams.get('revs') === '1') {
          const revs = onlyConfig(await listRevs());
          recordTiming('panel.config.revs', Date.now() - t0);
          return new Response(JSON.stringify({ ok: true, revs }), { headers: jsonHeaders });
        }

        const raw = url.searchParams.get('keys');
        const asked = raw ? raw.split(',').map((k) => k.trim()).filter(Boolean) : null;
        const keys = (asked ?? CONFIG_KEYS.slice()).filter(isConfigKey);
        const [entries, revs] = await Promise.all([loadEntries(keys), listRevs()]);
        recordTiming('panel.config.GET', Date.now() - t0);
        return new Response(JSON.stringify({ ok: true, entries, revs: onlyConfig(revs) }), {
          headers: jsonHeaders,
        });
      },

      PUT: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const t0 = Date.now();

        let body: { entries?: Record<string, string>; removed?: string[]; base?: Record<string, number> };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: 'invalid_json' }, { status: 400 });
        }

        const entries: Record<string, string> = {};
        for (const [k, v] of Object.entries(body?.entries ?? {})) {
          if (isConfigKey(k) && typeof v === 'string') entries[k] = v;
        }
        const removed = (Array.isArray(body?.removed) ? body.removed : []).filter(isConfigKey);
        if (panelShuttingDown()) {
          return Response.json({ ok: false, error: 'restarting' }, { status: 503, headers: { 'retry-after': '3' } });
        }

        try {
          const base = body?.base && typeof body.base === 'object' && !Array.isArray(body.base) ? body.base : undefined;
          const { changed, revs, rejected, current } = await saveEntries(entries, removed, { base });
          const touched = [...Object.keys(entries), ...removed];
          if (touched.length) {
            const domains = [...new Set(touched.map(configDomainOf))];
            for (const domain of domains) publishRealtime('config.changed', { domain });
          }
          recordTiming('panel.config.PUT', Date.now() - t0);
          return new Response(JSON.stringify({ ok: true, changed, revs: onlyConfig(revs), rejected, current }), {
            headers: jsonHeaders,
          });
        } catch (e) {
          return Response.json(
            { ok: false, error: 'write_failed', detail: (e as Error).message },
            { status: 500 },
          );
        }
      },
    },
  },
});
