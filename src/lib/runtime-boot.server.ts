// One boot hook for every runtime component added in Phases 1-5.
//
// Called from src/server.ts (web) and scripts/worker.mjs (worker). It is
// idempotent and never throws: any component that cannot start (missing
// dependency, unreachable Redis/Postgres) logs once and the panel keeps
// running on its previous behaviour.

import { flagSnapshot, isWorker, queueEnabled, role } from "@/lib/runtime-flags.server";
import { registerAllProcessors } from "@/lib/queue-processors.server";
import { startQueueWorker } from "@/lib/queue.server";
import { startScheduler } from "@/lib/scheduler.server";

const g = globalThis as unknown as { __panelBooted?: boolean };

export function bootRuntime(): void {
  if (g.__panelBooted) return;
  g.__panelBooted = true;

  const flags = flagSnapshot();
  console.log(`[panel-boot] role=${role()} ${JSON.stringify(flags)}`);

  try {
    // Always register: the web process needs them for the inline fallback.
    registerAllProcessors();
  } catch (e) {
    console.warn(`[panel-boot] processor registration failed: ${(e as Error).message}`);
  }

  try {
    startQueueWorker();
  } catch (e) {
    console.warn(`[panel-boot] queue worker failed: ${(e as Error).message}`);
  }

  try {
    // Only a process that does work owns the cron timers, so web replicas
    // can scale out without multiplying scheduled runs.
    if (isWorker()) startScheduler();
  } catch (e) {
    console.warn(`[panel-boot] scheduler failed: ${(e as Error).message}`);
  }

  // Start the 24/7 workers (quota/expiry enforcement, presence, node registry
  // sync) at boot in the process that owns the live ledgers, instead of on the
  // first heartbeat request. Account limits are enforced even when no admin
  // logs in and before any node reports in after a restart.
  if (!queueEnabled() || isWorker()) {
    void import("@/lib/heartbeat/bootstrap.server").catch((e) => {
      console.warn(`[panel-boot] background workers failed: ${(e as Error).message}`);
    });
  }
}