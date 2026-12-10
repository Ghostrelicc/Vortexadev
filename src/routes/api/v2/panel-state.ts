// PROMPT.md §10 — the replacement for `GET/PUT /api/panel/state`.
//
// The old endpoint served ONE JSON document holding every panel store, so a
// tab polling every 8 s pulled the whole panel each time. This one is
// revision-addressed and per key:
//
//   GET  /api/v2/panel-state?revs=1          → { revs: { key: rev } }   (tiny)
//   GET  /api/v2/panel-state?keys=a,b        → only those stores
//   GET  /api/v2/panel-state                 → first-load hydrate
//   PUT  /api/v2/panel-state                 → { entries, removed }
//
// Values are stored as rows in per-domain relational tables
// (src/lib/db/panel-state.repo.server.ts), never as a document.

import { createFileRoute } from '@tanstack/react-router';
import { requireAdmin } from '@/lib/panel-security';
import { recordTiming } from '@/lib/panel-timing.server';
import { panelShuttingDown } from '@/lib/panel-store.server';
import {
  invalidatePanelStateCache,
  listRevsShared,
  loadEntries,
  loadEntriesShared,
  loadHistory,
  saveEntries,
} from '@/lib/db/panel-state.repo.server';

const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export const Route = createFileRoute('/api/v2/panel-state')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const t0 = Date.now();
        const url = new URL(request.url);

        // Previous versions of one store (kept whenever a save removed or
        // shrank it), so an accidental wipe can always be restored.
        const historyOf = url.searchParams.get('history');
        if (historyOf) {
          const history = await loadHistory(historyOf);
          return new Response(JSON.stringify({ ok: true, key: historyOf, history }), { headers: jsonHeaders });
        }

        if (url.searchParams.get('revs') === '1') {
          const revs = await listRevsShared();
          recordTiming('panel.state.revs', Date.now() - t0);
          return new Response(JSON.stringify({ ok: true, revs }), { headers: jsonHeaders });
        }

        const raw = url.searchParams.get('keys');
        const keys = raw ? raw.split(',').map((k) => k.trim()).filter(Boolean) : undefined;
        const [entries, revs] = await Promise.all([
          keys?.length ? loadEntries(keys) : loadEntriesShared(),
          listRevsShared(),
        ]);
        recordTiming('panel.state.GET', Date.now() - t0);
        return new Response(JSON.stringify({ ok: true, entries, revs }), { headers: jsonHeaders });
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
        const entries = body?.entries && typeof body.entries === 'object' ? body.entries : {};
        const removed = Array.isArray(body?.removed) ? body.removed : [];
        // A restarting panel must not half-apply a save: answer 503 so the
        // browser keeps the change queued and retries after the restart.
        if (panelShuttingDown()) {
          return Response.json({ ok: false, error: 'restarting' }, { status: 503, headers: { 'retry-after': '3' } });
        }

        try {
          const base = body?.base && typeof body.base === 'object' && !Array.isArray(body.base) ? body.base : undefined;
          const { changed, revs, rejected, current } = await saveEntries(entries, removed, { base });
          invalidatePanelStateCache();
          recordTiming('panel.state.PUT', Date.now() - t0);
          return new Response(JSON.stringify({ ok: true, changed, revs, rejected, current }), { headers: jsonHeaders });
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
