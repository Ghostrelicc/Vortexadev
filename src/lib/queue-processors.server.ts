// Phase 3/5 — the job processors.
//
// Every processor is imported LAZILY inside its body. Route modules import
// `queue.server`, so a static import back into a route would create a cycle
// and drag route code into the worker process at boot.
//
// Registration is idempotent and happens from runtime boot, in both the web
// process (so inline fallback works) and the worker process (so it can
// actually consume). Same code either side of the queue — that is the whole
// point: turning PANEL_QUEUE off changes where work runs, never what runs.

import { registerProcessor } from "@/lib/queue.server";
import { publishRealtime } from "@/lib/realtime.server";

const g = globalThis as unknown as { __panelProcessorsRegistered?: boolean };

export function registerAllProcessors(): void {
  if (g.__panelProcessorsRegistered) return;
  g.__panelProcessorsRegistered = true;

  // Heavy half of a node heartbeat: ledger merge, per-user series, usage
  // journal append, hourly accrual, IP registry + strike evaluation.
  registerProcessor("node-heartbeat", async (data) => {
    const { processBeat } = await import("@/routes/api/public/node-heartbeat");
    const body = data?.body ?? {};
    await processBeat(body);

    // Phase 4 — the beat is fully accounted for, so tell every connected
    // admin session to refresh the two things that just changed. Publishing
    // from HERE (not from the HTTP handler) means the worker process is the
    // producer, and Redis pub/sub carries it to whichever web replica holds
    // the SSE connection.
    const nodeId = typeof body?.nodeId === "string" ? body.nodeId : "";
    publishRealtime("node.usage", { nodeId, at: Date.now() });
    publishRealtime("user.usage", { nodeId, at: Date.now() });
  });

  // Append-only usage journal write, kept as its own job so a slow store
  // can never stall a beat.
  registerProcessor("usage-ledger", async (data) => {
    const { persist } = await import("@/lib/panel-store.server");
    const rows = Array.isArray(data?.rows) ? data.rows : [];
    for (const row of rows) persist.appendUsageEvent(row);
  });

  // Scheduler-driven periodic work.
  registerProcessor("maintenance", async (data) => {
    const kind = String(data?.kind ?? "");
    if (kind === "checkpoint") {
      const { persist } = await import("@/lib/panel-store.server");
      persist.checkpoint();
      return;
    }
    if (kind === "retention") {
      const { persist } = await import("@/lib/panel-store.server");
      // Checkpoint first so the durable store is consistent, then let the
      // store's own retention rules (panel-retention.ts) apply on next write.
      persist.checkpoint();
      return;
    }
    if (kind === "master-beat") {
      // fetchMasterBeat() is browser-only (it returns {} when there is no
      // `window`), so this job used to do nothing at all — the local/master
      // node's SSH + Xray usage was only ever sampled while an admin tab was
      // open. Sample it server-side instead, from the panel's own API.
      const { syncMasterUsageFromPanel } = await import("@/lib/heartbeat/master-usage-sync.server");
      const res = await syncMasterUsageFromPanel();
      if (res.ok && (res.bytes ?? 0) > 0) {
        publishRealtime("node.usage", { nodeId: "master", at: Date.now() });
        publishRealtime("user.usage", { nodeId: "master", at: Date.now() });
      }
      return;
    }

    // Unknown kinds are ignored rather than throwing: an older worker must
    // survive a newer scheduler during a rolling restart.
  });
}