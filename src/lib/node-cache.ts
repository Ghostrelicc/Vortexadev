// Small in-memory TTL cache used by the multi-node fan-out paths.
//
// Two jobs:
//  1. Serve a fresh-enough answer without re-hitting a node agent.
//  2. Collapse concurrent callers for the same key onto ONE in-flight request
//     (thundering-herd guard) - with 50 nodes polled from several screens that
//     is the difference between 50 requests and 50xN.
//
// Dependency-free and byte-budgeted (LRU eviction) so it is safe to import on
// both the client and the server.

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number;
  size: number;
}

export class NodeCache {
  private cache = new Map<string, CacheEntry<unknown>>();
  private pendingRequests = new Map<string, Promise<unknown>>();
  private maxSize: number;
  private currentSize = 0;
  private hits = 0;
  private misses = 0;

  constructor(maxSizeMB = 50) {
    this.maxSize = maxSizeMB * 1024 * 1024;
  }

  async get<T>(key: string, fetcher: () => Promise<T>, ttl = 30_000): Promise<T> {
    const now = Date.now();

    const cached = this.cache.get(key);
    if (cached && now - cached.timestamp < cached.ttl) {
      this.hits++;
      return cached.data as T;
    }

    const inflight = this.pendingRequests.get(key);
    if (inflight) return inflight as Promise<T>;

    const promise = (async () => {
      const data = await fetcher();
      let size = 0;
      try {
        size = JSON.stringify(data)?.length ?? 0;
      } catch {
        size = 0; // non-serialisable payload: never let sizing break the fetch
      }
      while (this.cache.size && this.currentSize + size > this.maxSize) {
        this.evictLRU();
      }
      this.cache.set(key, { data, timestamp: Date.now(), ttl, size });
      this.currentSize += size;
      this.misses++;
      return data;
    })();

    this.pendingRequests.set(key, promise);
    try {
      return await promise;
    } finally {
      this.pendingRequests.delete(key);
    }
  }

  /** Drop one or more exact keys. */
  invalidate(key: string | string[]): void {
    const keys = Array.isArray(key) ? key : [key];
    for (const k of keys) {
      const entry = this.cache.get(k);
      if (entry) {
        this.currentSize -= entry.size;
        this.cache.delete(k);
      }
    }
  }

  /** Drop every key matching a `prefix:*` style pattern. */
  invalidatePattern(pattern: string): void {
    const parts = pattern.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const regex = new RegExp(`^${parts.join(".*")}$`);
    const toDelete: string[] = [];
    for (const [key, entry] of this.cache) {
      if (regex.test(key)) {
        toDelete.push(key);
        this.currentSize -= entry.size;
      }
    }
    toDelete.forEach((k) => this.cache.delete(k));
  }

  clear(): void {
    this.cache.clear();
    this.pendingRequests.clear();
    this.currentSize = 0;
  }

  getStats(): { hits: number; misses: number; hitRatio: string; size: string; entries: number } {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      hitRatio: total > 0 ? `${((this.hits / total) * 100).toFixed(2)}%` : "0%",
      size: `${(this.currentSize / 1024 / 1024).toFixed(2)}MB`,
      entries: this.cache.size,
    };
  }

  private evictLRU(): void {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [key, entry] of this.cache) {
      if (entry.timestamp < oldestTime) {
        oldestTime = entry.timestamp;
        oldestKey = key;
      }
    }
    if (oldestKey != null) {
      const entry = this.cache.get(oldestKey)!;
      this.currentSize -= entry.size;
      this.cache.delete(oldestKey);
    }
  }
}

export const nodeCache = new NodeCache(50);

/** Reject after `ms` so one unreachable node can never stall a whole fan-out. */
export function withTimeout<T>(promise: Promise<T>, ms = 5_000, label = "node"): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: timeout after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Query every node at once instead of one after another.
 *
 * Sequential fan-out costs O(nodes x latency): 50 nodes x 200ms = 10s. This
 * runs them concurrently with `Promise.allSettled`, so the total is the slowest
 * single node (bounded by `timeoutMs`), and a failed node yields `fallback`
 * instead of killing the whole batch.
 */
export async function mapNodesParallel<N, T>(
  nodes: readonly N[],
  fetcher: (node: N, index: number) => Promise<T>,
  opts: { timeoutMs?: number; fallback: (node: N, reason: unknown) => T; label?: string },
): Promise<T[]> {
  if (!nodes.length) return [];
  const settled = await Promise.allSettled(
    nodes.map((node, i) =>
      withTimeout(
        Promise.resolve().then(() => fetcher(node, i)),
        opts.timeoutMs ?? 5_000,
        opts.label ?? "node",
      ),
    ),
  );
  return settled.map((res, i) =>
    res.status === "fulfilled" ? res.value : opts.fallback(nodes[i], res.reason),
  );
}
