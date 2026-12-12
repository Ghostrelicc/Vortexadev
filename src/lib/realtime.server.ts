// Phase 4 — real-time push fabric.
//
// One publish call, two delivery paths:
//   • Redis pub/sub, when configured — lets ANY web replica deliver an event
//     produced by the worker process or by another replica. This is what makes
//     horizontal scaling possible: the SSE connection an admin holds on web-2
//     still receives a heartbeat processed on the worker.
//   • A process-local fan-out set, always — so a single-process install (the
//     default) gets the same push behaviour with no Redis at all.
//
// Payloads are deliberately TINY: an id, a status, a couple of counters. The
// client uses them to patch its cached row, not to replace a snapshot. This is
// the whole point of §5.3 — stop shipping the fleet document every 8 seconds.

import { redisPublish, redisSubscribe, redisReady } from "@/lib/redis.server";
import { upstreamRaw } from "@/lib/panel-upstream.server";
import { internalAuthToken } from "@/lib/panel-security";

export const REALTIME_CHANNEL = "panel:events";

export type RealtimeKind =
  | "node.status"
  | "node.usage"
  | "user.usage"
  | "fleet.alert"
  | "support.changed"
  // Tier A config write (hosts, aliases, regions, pricing, …). Payload is
  // `{ domain }` only — the client re-fetches that one config key.
  | "config.changed"
  | "ping";

export interface RealtimeEvent {
  kind: RealtimeKind;
  at: number;
  /** Small, patch-shaped payload. Never a full snapshot. */
  data: Record<string, unknown>;
}

type Listener = (event: RealtimeEvent) => void;

const g = globalThis as unknown as {
  __panelRtListeners?: Set<Listener>;
  __panelRtSubscribed?: boolean;
  __panelRtStats?: { published: number; delivered: number; listeners: number };
  __panelSupportWatch?: ReturnType<typeof setInterval>;
  __panelSupportRevision?: number;
  __panelSupportReading?: boolean;
};

const listeners = (g.__panelRtListeners ??= new Set<Listener>());
const stats = (g.__panelRtStats ??= { published: 0, delivered: 0, listeners: 0 });

function deliverLocal(event: RealtimeEvent): void {
  for (const fn of listeners) {
    try {
      fn(event);
      stats.delivered += 1;
    } catch {
      /* one bad subscriber must not stop the others */
    }
  }
}

/** Attach the Redis subscriber once per process, lazily.
 *
 *  Latches only once Redis is actually ready. It used to latch on the first
 *  call even while Redis was still connecting (an admin tab reconnects the
 *  instant the panel restarts), so the subscriber was never attached; once
 *  Redis came up every event went to Redis only and no open tab received it. */
function ensureSubscribed(): boolean {
  if (g.__panelRtSubscribed) return true;
  if (!redisReady()) return false;
  g.__panelRtSubscribed = true;
  redisSubscribe(REALTIME_CHANNEL, (payload) => {
    if (!payload || typeof payload !== "object") return;
    deliverLocal(payload as RealtimeEvent);
  });
  return true;
}

/**
 * Publish an event to every connected admin session, in this process and in
 * every other replica. Never throws, never blocks the caller.
 */
export function publishRealtime(kind: RealtimeKind, data: Record<string, unknown>): void {
  const event: RealtimeEvent = { kind, at: Date.now(), data };
  stats.published += 1;
  // Redis echoes back to this process's subscriber, so publishing to Redis is
  // enough — but only when that subscriber is attached; otherwise deliver here.
  if (redisReady() && ensureSubscribed()) {
    redisPublish(REALTIME_CHANNEL, event);
    return;
  }
  deliverLocal(event);
}

/** Subscribe this process (i.e. one SSE connection) to the stream. */
export function subscribeRealtime(fn: Listener): () => void {
  ensureSubscribed();
  listeners.add(fn);
  stats.listeners = listeners.size;
  if (!g.__panelSupportWatch) {
    const read = async () => {
      if (g.__panelSupportReading || !listeners.size) return;
      g.__panelSupportReading = true;
      try {
        const token = internalAuthToken();
        if (!token) return;
        const response = await upstreamRaw("/admin/support/revision", { headers: { "x-internal-token": token }, timeoutMs: 2000 });
        if (response.status !== 200 || !response.body) return;
        const revision = Number(JSON.parse(response.body).revision);
        if (!Number.isSafeInteger(revision) || revision === g.__panelSupportRevision) return;
        g.__panelSupportRevision = revision;
        deliverLocal({ kind: "support.changed", at: Date.now(), data: {} });
      } catch {
        return;
      } finally {
        g.__panelSupportReading = false;
      }
    };
    void read();
    g.__panelSupportWatch = setInterval(() => void read(), 2000);
    g.__panelSupportWatch.unref?.();
  }
  return () => {
    listeners.delete(fn);
    stats.listeners = listeners.size;
    if (!listeners.size && g.__panelSupportWatch) {
      clearInterval(g.__panelSupportWatch);
      g.__panelSupportWatch = undefined;
    }
  };
}

export function realtimeHealth() {
  return {
    transport: redisReady() ? "redis-pubsub" : "in-process",
    channel: REALTIME_CHANNEL,
    ...stats,
    listeners: listeners.size,
  };
}
