// Phase 2 — cross-process read cache + request coalescing.
//
// The panel already coalesces reads in two places:
//   • src/lib/panel-kv.ts        — in the BROWSER (one in-flight fetch per key)
//   • panel-store.server.ts      — an in-process Map cache for KV reads
//
// The in-process one is only correct while exactly one process owns the
// state. As soon as a second process exists (Phase 4 worker, or a second web
// process) a value written by one process is invisible to the other's cache.
// This module is the shared replacement: a Redis-backed cache with the same
// coalescing semantics and an in-memory fallback when Redis is unavailable.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { redisDel, redisGetJson, redisPublish, redisReady, redisSetJson, redisSubscribe } from "@/lib/redis.server";

const PREFIX = "panel:cache:";
export const INVALIDATE_CHANNEL = "panel:cache:invalidate";

const g = globalThis as unknown as {
  __panelCacheLocal?: Map<string, { at: number; value: unknown }>;
  __panelCacheInflight?: Map<string, Promise<unknown>>;
  __panelCacheSub?: boolean;
  __panelCacheStats?: { hits: number; misses: number; coalesced: number };
};

const local = (g.__panelCacheLocal ??= new Map());
const LOCAL_CACHE_LIMIT = 512;

function remember(key: string, value: unknown) {
  local.delete(key);
  local.set(key, { at: Date.now(), value });
  if (local.size > LOCAL_CACHE_LIMIT) {
    const oldest = local.keys().next().value;
    if (oldest !== undefined) local.delete(oldest);
  }
}

const inflight = (g.__panelCacheInflight ??= new Map());
const stats = (g.__panelCacheStats ??= { hits: 0, misses: 0, coalesced: 0 });

/** Listen for other processes invalidating a key so our local tier can never
 *  serve a value that another process has already overwritten. */
function ensureSubscription(): void {
  if (g.__panelCacheSub) return;
  g.__panelCacheSub = true;
  redisSubscribe(INVALIDATE_CHANNEL, (payload) => {
    const key = typeof payload?.key === "string" ? payload.key : null;
    if (key) local.delete(key);
    else local.clear();
  });
}

/**
 * Read-through cache with single-flight semantics.
 *
 * Tiers, in order: local memory (sub-ms, invalidated by pub/sub) → Redis
 * (shared across processes) → `load()`. Concurrent callers for the same key
 * share one `load()` call, exactly like the browser-side coalescer.
 */
export async function cachedRead<T>(key: string, ttlMs: number, load: () => Promise<T> | T): Promise<T> {
  ensureSubscription();
  const hit = local.get(key);
  if (hit && Date.now() - hit.at < ttlMs) {
    stats.hits += 1;
    return hit.value as T;
  }
  if (hit) local.delete(key);
  const pending = inflight.get(key);
  if (pending) {
    stats.coalesced += 1;
    return (await pending) as T;
  }

  const p = (async () => {
    if (redisReady()) {
      const shared = await redisGetJson<{ v: T }>(PREFIX + key);
      if (shared && shared.v !== undefined) {
        remember(key, shared.v);
        return shared.v;
      }
    }
    stats.misses += 1;
    const value = await load();
    remember(key, value);
    await redisSetJson(PREFIX + key, { v: value }, ttlMs);
    return value;
  })().finally(() => {
    inflight.delete(key);
  });

  inflight.set(key, p as Promise<unknown>);
  return (await p) as T;
}

/** Drop a key everywhere: locally, in Redis, and in every other process. */
export function invalidate(key: string): void {
  local.delete(key);
  void redisDel(PREFIX + key);
  redisPublish(INVALIDATE_CHANNEL, { key });
}

export function cacheHealth() {
  return { entries: local.size, inflight: inflight.size, ...stats, shared: redisReady() };
}