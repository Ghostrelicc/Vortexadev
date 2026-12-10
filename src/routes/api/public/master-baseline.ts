// Shared master-node baseline endpoint (Task 2).
//
// The panel's own VPS ("master node") never runs the Python agent, so
// master telemetry has always been computed in the browser by
// src/lib/master-beat.ts. That module kept its per-user cumulative usage
// baseline (`lastUserUsage`) and last-sample time in browser globals —
// which reset every page load and diverge between admins on different
// tabs. Result: every fresh tab reported zero master traffic for one full
// poll cycle, and two admins looking at the dashboard at the same time
// could see different online-user lists for the master.
//
// Fix: keep that baseline server-side, shared across every admin session.
// Every client tab reads the shared baseline on start (so the first delta
// it computes is against real prior state, not zero) and posts back its
// fresh cumulative sample after each tick. The store survives panel
// restarts via the panel-store persistence layer.

import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { persist, type MasterBaseline } from "@/lib/panel-store.server";

// Single per-process cell — the client-visible half of what panel-store
// hydrates on boot. Kept on globalThis so Vite HMR preserves it.
const g = globalThis as unknown as { __masterBaseline?: MasterBaseline };
if (!g.__masterBaseline) g.__masterBaseline = { usage: {}, at: 0 };

/** Direct read for local server callers (not exported over HTTP). */
export function readMasterBaseline(): MasterBaseline {
  return { usage: { ...g.__masterBaseline!.usage }, at: g.__masterBaseline!.at };
}

/** Direct write for local server callers (used at boot to hydrate). */
export function writeMasterBaseline(b: MasterBaseline): void {
  g.__masterBaseline = { usage: { ...b.usage }, at: b.at || Date.now() };
  persist.saveMasterBaseline(g.__masterBaseline);
}

/** Drop the cumulative watermark of deleted usernames.
 *
 *  Keys are `${group}:${username}`. A deleted account leaves its last known
 *  total behind; a new account created with the same username starts at zero,
 *  so every byte it moves up to the old watermark would produce a negative
 *  delta and never be credited to the master node. */
export function forgetMasterBaselineUsers(names: Iterable<string>): number {
  const drop = new Set(Array.from(names, (n) => String(n ?? "").trim()).filter(Boolean));
  if (!drop.size) return 0;
  const cur = g.__masterBaseline!;
  const usage: Record<string, number> = {};
  let removed = 0;
  for (const [key, value] of Object.entries(cur.usage)) {
    const user = key.slice(key.indexOf(":") + 1);
    if (drop.has(user) || drop.has(key)) {
      removed += 1;
      continue;
    }
    usage[key] = value;
  }
  if (!removed) return 0;
  writeMasterBaseline({ usage, at: Date.now() });
  return removed;
}

export const Route = createFileRoute("/api/public/master-baseline")({
  server: {
    handlers: {
      // GET returns the shared per-user cumulative bytes + when they were
      // last sampled. Admin-only: it doesn't contain secrets, but publishing
      // per-user byte counts to any browser would leak account usage.
      GET: async ({ request }) => {
        const bad = requireAdmin(request);
        if (bad) return bad;
        return Response.json({ ok: true, ...readMasterBaseline() });
      },
      // POST takes the fresh cumulative sample the browser just observed
      // and stores it as the new shared baseline. Because master-node
      // usage is a monotonic sum of every account's usedBytes, we accept
      // whichever payload has strictly higher `at` — a lagging tab can't
      // overwrite a fresher baseline written by another admin.
      POST: async ({ request }) => {
        const bad = requireAdmin(request);
        if (bad) return bad;
        let body: { usage?: Record<string, number>; at?: number } = {};
        try { body = (await request.json()) as typeof body; } catch { /* ignore */ }
        const at = Number(body.at) || Date.now();
        if (at <= g.__masterBaseline!.at) {
          return Response.json({ ok: true, skipped: true, at: g.__masterBaseline!.at });
        }
        const usage: Record<string, number> = {};
        for (const [k, v] of Object.entries(body.usage ?? {})) {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 0) usage[String(k)] = Math.round(n);
        }
        writeMasterBaseline({ usage, at });
        return Response.json({ ok: true, at });
      },
    },
  },
});
