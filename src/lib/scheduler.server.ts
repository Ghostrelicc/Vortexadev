// Phase 5 — cron scheduler.
//
// Periodic work used to be a pile of ad hoc setInterval loops, each doing its
// job inline on whatever process happened to own the timer. This scheduler
// runs only in a process that does work (ROLE=worker|all, PANEL_SCHEDULER=1)
// and ENQUEUES maintenance jobs instead of running them inline, so the actual
// work is subject to the same queue back-pressure as heartbeats.
//
// node-cron is used when installed; otherwise we fall back to plain intervals
// with the same cadence, so switching the dependency off changes nothing
// functionally.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { optionalModule } from "@/lib/optional-module.server";
import { enqueue } from "@/lib/queue.server";
import { schedulerEnabled } from "@/lib/runtime-flags.server";

interface Task {
  name: string;
  /** Standard 5-field cron expression. */
  cron: string;
  /** Fallback cadence when node-cron is unavailable. */
  everyMs: number;
  kind: "checkpoint" | "retention" | "usage-reset" | "master-beat";
}

const TASKS: Task[] = [
  // Flush the durable store — replaces the ad hoc 30 s checkpoint ticker.
  { name: "checkpoint", cron: "* * * * *", everyMs: 60_000, kind: "checkpoint" },
  // Trim journals / expired buckets once an hour.
  { name: "retention", cron: "7 * * * *", everyMs: 3_600_000, kind: "retention" },
  // Daily + monthly quota rollovers.
  { name: "usage-reset", cron: "*/5 * * * *", everyMs: 300_000, kind: "usage-reset" },
  // Master (panel VPS) telemetry synthesis, so the master card stays live
  // even with no admin tab open.
  { name: "master-beat", cron: "*/1 * * * *", everyMs: 60_000, kind: "master-beat" },
];

const g = globalThis as unknown as { __panelScheduler?: { stop: () => void; tasks: string[] } };

export function startScheduler(): void {
  if (!schedulerEnabled()) return;
  if (g.__panelScheduler) return;

  const cron = optionalModule<any>("node-cron");
  const handles: Array<() => void> = [];

  for (const task of TASKS) {
    const fire = () => {
      void enqueue("maintenance", { kind: task.kind, at: Date.now() }).catch((e) => {
        console.warn(`[panel-scheduler] ${task.name} failed: ${(e as Error).message}`);
      });
    };
    if (cron?.schedule) {
      const job = cron.schedule(task.cron, fire);
      handles.push(() => job.stop?.());
    } else {
      const t = setInterval(fire, task.everyMs);
      (t as any).unref?.();
      handles.push(() => clearInterval(t));
    }
  }

  g.__panelScheduler = {
    stop: () => handles.forEach((h) => h()),
    tasks: TASKS.map((t) => t.name),
  };
  console.log(`[panel-scheduler] started (${cron ? "node-cron" : "interval fallback"}): ${TASKS.map((t) => t.name).join(", ")}`);
}

export function schedulerHealth() {
  return {
    enabled: schedulerEnabled(),
    running: !!g.__panelScheduler,
    tasks: g.__panelScheduler?.tasks ?? TASKS.map((t) => t.name),
  };
}