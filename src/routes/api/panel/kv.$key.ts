import { createFileRoute } from '@tanstack/react-router';
import { PROFILE_SECRET_FIELDS, PROFILE_SECRET_STORED, redactProfileSecrets } from "@/lib/node-configs";
import { requireAdmin } from '@/lib/panel-security';
import { kvGet, kvMergeEntries, kvPut } from '@/lib/panel-store.server';
import { recordTiming, timed } from '@/lib/panel-timing.server';
import { projectNodeRows } from '@/lib/db/registry-project.server';
import { guardNodeRegistryWrite } from '@/lib/node-registry-guard.server';
import { redactNodeSecrets, stashNodeSecrets } from '@/lib/node-secret-vault.server';
import { reapplyBeatFacts } from '@/lib/node-registry-sync.server';
import { readFleetBeats as readBeats } from '@/lib/agent-beats.server';
import { retainEarningsHistory, type EarningsScope } from '@/lib/node-earnings';
import { parseXrayRuleSet, XRAY_FLEET_SCOPE, XRAY_RULE_SETS_KEY } from '@/lib/xray-rule-sets';

/** Short read cache per key + in-flight dedupe.
 *
 *  Many components poll their own key independently; without this, N tabs × M
 *  keys hit the driver every few seconds. The TTL is deliberately tiny (3 s) so
 *  cross-admin propagation still feels immediate, and a local write drops the
 *  entry outright. */
const TTL_MS = 3_000;

const cache = ((globalThis as any).__panelKvRouteCache ??= {
  bodies: new Map<string, { at: number; body: string }>(),
  inflight: new Map<string, Promise<string>>(),
}) as {
  bodies: Map<string, { at: number; body: string }>;
  inflight: Map<string, Promise<string>>;
};

const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function readBody(key: string): Promise<string> {
  const hit = cache.bodies.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.body);

  const pending = cache.inflight.get(key);
  if (pending) return pending;

  const p = (async () => {
    try {
      const t0 = Date.now();
      let value = kvGet(`panel:kv:${key}`) ?? null;
      // A read response must NEVER carry a node bearer secret: it would be
      // visible in every admin browser (DevTools/localStorage). The real value
      // lives only in the server-side vault; the client sees a sentinel.
      if (key === 'nodes.v1') value = redactNodeSecrets(value) as typeof value;
      if (key === 'nodeConfigs.v1') value = redactProfileSecrets(value) as typeof value;
      const body = JSON.stringify({ ok: true, value });
      recordTiming('panel.kv.build', Date.now() - t0);
      cache.bodies.set(key, { at: Date.now(), body });
      return body;
    } finally {
      cache.inflight.delete(key);
    }
  })();
  cache.inflight.set(key, p);
  return p;
}

/** FNV-1a — cheap change detector, not a security digest. */
function etagOf(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36) + s.length.toString(36);
}

export const Route = createFileRoute('/api/panel/kv/$key')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const t0 = Date.now();
        const denied = requireAdmin(request);
        if (denied) return denied;
        const body = await readBody(params.key);
        // Conditional read: an unchanged value costs a 304 with no body.
        const etag = `W/"${etagOf(body)}"`;
        recordTiming('panel.kv.GET', Date.now() - t0);
        if (request.headers.get('if-none-match') === etag) {
          return new Response(null, { status: 304, headers: { ...jsonHeaders, etag } });
        }
        return new Response(body, { headers: { ...jsonHeaders, etag } });
      },
      PUT: async ({ request, params }) => {
        const t0 = Date.now();
        const denied = requireAdmin(request);
        if (denied) return denied;
        let body: { value?: unknown; patch?: Record<string, unknown>; remove?: string[] };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: 'invalid_json' }, { status: 400 });
        }
        if (params.key === XRAY_RULE_SETS_KEY) {
          const patch = Object.entries(body?.patch ?? {});
          const remove = body?.remove ?? [];
          const validScope = (scope: unknown): scope is string => typeof scope === "string" &&
            (scope === XRAY_FLEET_SCOPE || (/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(scope) && scope !== "__proto__" && scope !== "constructor"));
          if (!body?.patch || typeof body.patch !== "object" || Array.isArray(body.patch) ||
              !Array.isArray(remove) || patch.length + remove.length !== 1 ||
              remove.some((scope) => !validScope(scope)) ||
              patch.some(([scope, value]) => !validScope(scope) || !parseXrayRuleSet(value))) {
            return Response.json({ ok: false, error: "invalid_xray_rule_set" }, { status: 400 });
          }
          const value = await kvMergeEntries(`panel:kv:${params.key}`,
            Object.fromEntries(patch.map(([scope, value]) => [scope, parseXrayRuleSet(value)])), remove);
          cache.bodies.delete(params.key);
          return Response.json({ ok: true, value });
        }
        if (params.key === 'nodeConfigs.v1' || params.key === 'accountConfigs.v1') {
          const incoming = body?.patch ?? body?.value;
          if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming) ||
              Object.values(incoming).some((entry) => !Array.isArray(entry))) {
            return Response.json({ ok: false, error: 'invalid_config_patch' }, { status: 400 });
          }
          const removals = body.patch && Array.isArray(body.remove) ? body.remove.filter((key) => typeof key === 'string') : [];
          const value = await kvMergeEntries(
            `panel:kv:${params.key}`,
            incoming as Record<string, unknown>,
            removals,
            (previous, next) => {
              if (!body.patch && previous) return previous;
              if (params.key !== "nodeConfigs.v1" || !Array.isArray(next)) return next;
              const stored = new Map((Array.isArray(previous) ? previous : []).filter((row) => row && typeof row === "object").map((row) => [row.id, row]));
              return next.map((row) => {
                if (!row || typeof row !== "object") return row;
                const prior = stored.get(row.id);
                const restored = { ...row };
                for (const field of PROFILE_SECRET_FIELDS) {
                  if (restored[field] === PROFILE_SECRET_STORED) restored[field] = prior?.[field] ?? "";
                }
                return restored;
              });
            },
          );
          cache.bodies.delete(params.key);
          return Response.json({ ok: true, value: params.key === "nodeConfigs.v1" ? redactProfileSecrets(value) : value });
        }
        if ((params.key === 'nodeSlotDomains.v1' || params.key === 'nodeSlotOpts.v1') && body.patch) {
          const merged = await kvMergeEntries("panel:kv:" + params.key, body.patch, [], (previous, next) => {
            const row = { ...(previous as Record<string, unknown> ?? {}) };
            for (const [slot, value] of Object.entries(next as Record<string, unknown> ?? {})) {
              if (value === null) delete row[slot];
              else row[slot] = value;
            }
            return row;
          });
          cache.bodies.delete(params.key);
          return Response.json({ ok: true, value: merged });
        }
        if (params.key === 'accountOutbounds.v1'  && body?.patch && typeof body.patch === 'object') {
          const remove = Array.isArray(body.remove) ? body.remove.map(String) : [];
          const merged = await kvMergeEntries(`panel:kv:${params.key}`, body.patch, remove, (previous, next) => {
            const scope = previous as { byNode?: Record<string, string>; siteExemptByNode?: Record<string, boolean> } | undefined;
            const update = next as { byNode?: Record<string, string>; siteExemptByNode?: Record<string, boolean> };
            const byNode = { ...scope?.byNode };
            for (const [nodeId, outboundId] of Object.entries(update.byNode ?? {})) {
              if (typeof outboundId === 'string') byNode[nodeId] = outboundId;
              else if (outboundId === null) delete byNode[nodeId];
            }
            const siteExemptByNode = Object.fromEntries(Object.entries({ ...scope?.siteExemptByNode, ...update.siteExemptByNode })
              .filter(([nodeId, exempt]) => nodeId !== "__proto__" && exempt === true));
            return { ...scope, byNode, siteExemptByNode };
          });
          cache.bodies.delete(params.key);
          return Response.json({ ok: true, value: merged });
        }
        // Account assignments: queued per-account merge, so concurrent admins
        // never overwrite each other's saves.
        if (params.key === 'accountScopes.v1') {
          const isPatch = body?.patch && typeof body.patch === 'object' && !Array.isArray(body.patch);
          const incoming = isPatch ? body.patch : body?.value;
          if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
            return Response.json({ ok: false, error: 'invalid_account_scope' }, { status: 400 });
          }
          const remove = isPatch && Array.isArray(body.remove) ? body.remove.map(String) : [];
          const patch = Object.fromEntries(Object.entries(incoming).filter(([, value]) =>
            value && typeof value === 'object' && !Array.isArray(value),
          ));
          const merged = await kvMergeEntries('panel:kv:accountScopes.v1', patch, remove, (old, value) => {
            if (!isPatch && old) return old;
            const scope = value as EarningsScope;
            return { ...scope, earningsNodeHistory: retainEarningsHistory(old as EarningsScope | undefined, scope) };
          });
          cache.bodies.delete(params.key);
          recordTiming('panel.kv.PUT', Date.now() - t0);
          return Response.json({ ok: true, changed: true, value: merged });
        }
        // A stale browser tab mirrors its own (older, shorter) fleet snapshot
        // here. Never let that delete nodes or blank admin-owned fields.
        let value = body?.value ?? null;
        let guard: { restored: string[]; preserved: string[] } | null = null;
        if (params.key === 'nodes.v1') {
          const g = timed('panel.kv.nodes.guard', () => guardNodeRegistryWrite(value));
          value = g.value as typeof value;
          guard = { restored: g.restored, preserved: g.preserved };
          // Heartbeat-derived facts belong to the server: a browser saving an
          // admin edit from an older copy must not roll them back.
          value = timed('panel.kv.nodes.beats', () => reapplyBeatFacts(value, readBeats() as never)) as typeof value;
          // Lift real bearer secrets into the server-side vault and persist the
          // registry with a sentinel in their place.
          value = timed('panel.kv.nodes.stash', () => stashNodeSecrets(value)) as typeof value;
        }
        // kvPut trims retention-capped blobs and skips no-op writes.
        const changed = kvPut(`panel:kv:${params.key}`, value);
        cache.bodies.delete(params.key);
        // The node registry also lands in `rel_nodes` (PROMPT.md §3).
        // Fire-and-forget by contract — never awaited on the request path.
        if (changed && params.key === 'nodes.v1') timed('panel.kv.nodes.project', () => { projectNodeRows(value); });

        recordTiming('panel.kv.PUT', Date.now() - t0);
        return Response.json({ ok: true, changed, ...(guard ? { guard } : {}) });
      },
    },
  },
});
