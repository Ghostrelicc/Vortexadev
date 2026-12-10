// Phase 3 — Redis-backed job queue with an inline fallback.
//
// Contract: `enqueue()` NEVER drops work.
//   • Queue available (BullMQ + Redis) → the job is added and a worker
//     (this process in ROLE=all, or the dedicated ROLE=worker process)
//     consumes it.
//   • Queue unavailable → the processor runs inline, exactly like today.
//
// That is what makes Phase 3 safe to switch off with PANEL_QUEUE=0: the same
// processor function runs, just on the request thread again.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { optionalModule } from "@/lib/optional-module.server";
import { queueEnabled, redisUrl, isWorker } from "@/lib/runtime-flags.server";

// IP-strike evaluation is deliberately NOT a job: it needs the live fleet-IP
// map, which is process state rather than serialisable payload, so it stays
// inside the heartbeat processor.
export type JobName = "node-heartbeat" | "usage-ledger" | "maintenance";

export type Processor = (data: any) => Promise<void> | void;

const QUEUE_NAME = "panel";

const g = globalThis as unknown as {
  __panelQueue?: any;
  __panelQueueWorker?: any;
  __panelProcessors?: Map<JobName, Processor>;
  __panelQueueStats?: { enqueued: number; inline: number; processed: number; failed: number; lastError: string | null; lastProcessedAt: number };
};

const processors = (g.__panelProcessors ??= new Map<JobName, Processor>());
const stats = (g.__panelQueueStats ??= {
  enqueued: 0, inline: 0, processed: 0, failed: 0, lastError: null, lastProcessedAt: 0,
});

export function registerProcessor(name: JobName, fn: Processor): void {
  processors.set(name, fn);
}

function bullmq(): any | null {
  return optionalModule<any>("bullmq");
}

function connection(): any | null {
  const url = redisUrl();
  if (!url) return null;
  const IORedis = optionalModule<any>("ioredis");
  const Ctor = IORedis?.default ?? IORedis;
  if (!Ctor) return null;
  // BullMQ requires its own connection with maxRetriesPerRequest: null.
  return new Ctor(url, { maxRetriesPerRequest: null, enableReadyCheck: false });
}

/** The producer-side queue, or null when the queue is off/unavailable. */
export function queue(): any | null {
  if (!queueEnabled()) return null;
  if (g.__panelQueue !== undefined) return g.__panelQueue;
  const mq = bullmq();
  const conn = mq ? connection() : null;
  if (!mq?.Queue || !conn) {
    g.__panelQueue = null;
    return null;
  }
  try {
    g.__panelQueue = new mq.Queue(QUEUE_NAME, {
      connection: conn,
      defaultJobOptions: {
        removeOnComplete: 1_000,
        removeOnFail: 5_000,
        attempts: 3,
        backoff: { type: "exponential", delay: 1_000 },
      },
    });
  } catch (e) {
    stats.lastError = (e as Error).message;
    g.__panelQueue = null;
  }
  return g.__panelQueue ?? null;
}

/** Run one job through its registered processor. */
export async function runJob(name: JobName, data: any): Promise<void> {
  const fn = processors.get(name);
  if (!fn) throw new Error(`no processor registered for job "${name}"`);
  try {
    await fn(data);
    stats.processed += 1;
    stats.lastProcessedAt = Date.now();
  } catch (e) {
    stats.failed += 1;
    stats.lastError = (e as Error).message;
    throw e;
  }
}

/**
 * Hand work to the queue, or run it inline when there is no queue.
 * Returns true when the work was queued (i.e. did NOT run inline).
 */
export async function enqueue(name: JobName, data: any, opts: { jobId?: string } = {}): Promise<boolean> {
  const q = queue();
  if (q) {
    try {
      await q.add(name, data, opts.jobId ? { jobId: opts.jobId } : undefined);
      stats.enqueued += 1;
      return true;
    } catch (e) {
      // Redis hiccup: fall through to inline so a heartbeat is never lost.
      stats.lastError = (e as Error).message;
      console.warn(`[panel-queue] enqueue failed (${(e as Error).message}); processing inline.`);
    }
  }
  stats.inline += 1;
  await runJob(name, data);
  return false;
}

/** Start consuming jobs. Called from the runtime boot in ROLE=worker|all. */
export function startQueueWorker(): void {
  if (!queueEnabled() || !isWorker()) return;
  if (g.__panelQueueWorker) return;
  const mq = bullmq();
  const conn = mq ? connection() : null;
  if (!mq?.Worker || !conn) return;
  try {
    const worker = new mq.Worker(
      QUEUE_NAME,
      async (job: any) => {
        await runJob(job.name as JobName, job.data);
      },
      { connection: conn, concurrency: Number(process.env.PANEL_QUEUE_CONCURRENCY || 4) },
    );
    worker.on("failed", (_job: any, err: Error) => {
      stats.failed += 1;
      stats.lastError = err?.message ?? null;
    });
    g.__panelQueueWorker = worker;
    console.log(`[panel-queue] worker consuming "${QUEUE_NAME}" jobs.`);
  } catch (e) {
    stats.lastError = (e as Error).message;
    console.warn(`[panel-queue] worker failed to start: ${(e as Error).message}`);
  }
}

/** Depth/lag numbers for /api/status. */
export async function queueHealth() {
  const q = queue();
  const base = {
    enabled: queueEnabled(),
    active: !!q,
    consuming: !!g.__panelQueueWorker,
    ...stats,
    depth: null as number | null,
    lagMs: stats.lastProcessedAt ? Date.now() - stats.lastProcessedAt : null,
  };
  if (!q) return base;
  try {
    const counts = await q.getJobCounts("waiting", "active", "delayed", "failed");
    base.depth = Number(counts?.waiting ?? 0) + Number(counts?.active ?? 0) + Number(counts?.delayed ?? 0);
    return { ...base, counts };
  } catch (e) {
    return { ...base, lastError: (e as Error).message };
  }
}