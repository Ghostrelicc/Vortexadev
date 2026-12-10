// Master-node per-user usage bridge.
//
// The panel VPS ("master node") runs no Python agent, so nothing ever posts a
// heartbeat for it. src/lib/master-beat.ts has always POSTed the panel's own
// authoritative per-account counters here so the master's traffic lands in the
// same protocol-scoped hourly ledger every remote node writes to — but this
// route did not exist, so every POST 404'd.
//
// Consequence of the missing route (the "fake usage" report): with no hourly
// buckets for the master, the dashboard's TODAY / LAST 7 DAYS / LAST 30 DAYS
// cards had nothing to sum and fell back to the cumulative account total, so
// every window showed the exact same number as "Total usage".
//
// syncMasterUserUsage() does the real work: it keeps a per-user baseline and
// credits only the measured increase, so a panel restart or a fresh tab can
// never re-bill traffic that was already recorded.

import { panelShuttingDown } from "@/lib/panel-store.server";
import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";

// Concurrency: this bridge is posted by EVERY open admin tab (master-beat, 4s
// cache) and by the 60s server cron, all carrying a full cumulative snapshot.
// The ledger's read-modify-write (baseline -> measured gain) is only idempotent
// when one caller runs at a time; two overlapping calls each diff against the
// same stale baseline and book the gain twice into the hourly/minute buckets.
// A per-node promise chain serialises them.
const syncLocks = new Map<string, Promise<unknown>>();

function withNodeLock<T>(nodeId: string, run: () => T | Promise<T>): Promise<T> {
  const prev = syncLocks.get(nodeId) ?? Promise.resolve();
  const next = prev.then(run, run);
  syncLocks.set(
    nodeId,
    next.catch(() => undefined).finally(() => {
      if (syncLocks.get(nodeId) === next) syncLocks.delete(nodeId);
    }),
  );
  return next;
}

interface AccountRow {
  accountId?: string;
  username?: string;
  protocol?: string;
  usedBytes?: number;
}

export const Route = createFileRoute("/api/public/master-user-usage")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const bad = requireAdmin(request);
        if (bad) return bad;
        if (panelShuttingDown()) {
          return Response.json({ ok: false, error: "restarting" }, { status: 503, headers: { "retry-after": "3" } });
        }

        let body: { nodeId?: string; accounts?: AccountRow[] } = {};
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
        }

        const nodeId = String(body.nodeId ?? "").trim().slice(0, 64);
        if (!nodeId) return Response.json({ ok: false, error: "nodeId required" }, { status: 400 });

        const rows = Array.isArray(body.accounts) ? body.accounts.slice(0, 5000) : [];
        if (!rows.length) return Response.json({ ok: true, users: 0, bytes: 0, skipped: "no accounts" });

        // Single writer per window: the panel samples the master's counters
        // server-side on a cron (master-usage-sync.server.ts). This
        // browser-driven post stands down ONLY when that sampler has proven
        // itself by writing a fresh marker into the shared store.
        //
        // Do NOT turn this back into "skip whenever the queue is enabled":
        // when the worker cron is not actually sampling (queue on but job not
        // running / panel API unreachable), nothing credits the master and
        // every account reports 0 usage forever. The bridge is the fallback
        // writer, so an unconditional bail is a data-loss bug, not a
        // double-count guard.
        const { serverSamplerActive } = await import("@/lib/heartbeat/master-usage-sync.server");
        if (serverSamplerActive()) {
          return Response.json({ ok: true, users: 0, bytes: 0, skipped: "server sampler owns master" });
        }


        // No direction share is accepted. The master's per-account source is a
        // total with no per-direction counter, and the panel VPS interface
        // ratio is not VPN direction. Undirected bytes are recorded as such.
        const { syncMasterUserUsage } = await import("@/lib/heartbeat/ssh-ingest.server");

        const res = await withNodeLock(nodeId, () => syncMasterUserUsage(
          nodeId,
          rows.map((r) => ({
            accountId: String(r.accountId ?? "").trim().slice(0, 64),
            username: String(r.username ?? r.accountId ?? "").trim().slice(0, 64),
            protocol: String(r.protocol ?? "xray"),
            usedBytes: Math.max(0, Number(r.usedBytes ?? 0)),
          })).filter((r) => r.accountId || r.username),
        ));

        return Response.json({ ok: true, ...res });
      },
    },
  },
});
