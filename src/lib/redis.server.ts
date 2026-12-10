// Phase 2 — Redis connection handling.
//
// Optional by construction: if `ioredis` is not installed, PANEL_REDIS_URL is
// unset, or the server is unreachable, every helper here degrades to "no
// Redis" and callers fall back to their in-process behaviour.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { optionalModule } from "@/lib/optional-module.server";
import { redisUrl } from "@/lib/runtime-flags.server";

const g = globalThis as unknown as {
  __panelRedis?: any;
  __panelRedisSub?: any;
  __panelRedisState?: { connected: boolean; lastError: string | null; attempted: boolean };
};

const state = (g.__panelRedisState ??= { connected: false, lastError: null, attempted: false });

function makeClient(): any | null {
  const url = redisUrl();
  if (!url) return null;
  const IORedis = optionalModule<any>("ioredis");
  const Ctor = IORedis?.default ?? IORedis;
  if (!Ctor) {
    state.lastError = "ioredis is not installed";
    return null;
  }
  try {
    const client = new Ctor(url, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: false,
      retryStrategy: (times: number) => Math.min(times * 500, 5_000),
    });
    client.on("ready", () => {
      state.connected = true;
      state.lastError = null;
    });
    client.on("error", (e: Error) => {
      state.connected = false;
      state.lastError = e.message;
    });
    client.on("end", () => {
      state.connected = false;
    });
    return client;
  } catch (e) {
    state.lastError = (e as Error).message;
    return null;
  }
}

/** Shared command client. Null when Redis is unavailable in this process. */
export function redis(): any | null {
  if (!redisUrl()) return null;
  if (!g.__panelRedis) {
    state.attempted = true;
    g.__panelRedis = makeClient();
  }
  return g.__panelRedis ?? null;
}

/** Separate connection for pub/sub — a subscribed client can't run commands. */
export function redisSubscriber(): any | null {
  if (!redisUrl()) return null;
  if (!g.__panelRedisSub) g.__panelRedisSub = makeClient();
  return g.__panelRedisSub ?? null;
}

export function redisReady(): boolean {
  const c = redis();
  return !!c && (c.status === "ready" || state.connected);
}

export function redisHealth() {
  return {
    configured: !!redisUrl(),
    connected: redisReady(),
    lastError: state.lastError,
  };
}

export async function redisGetJson<T>(key: string): Promise<T | null> {
  const c = redis();
  if (!c || !redisReady()) return null;
  try {
    const raw = await c.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch (e) {
    state.lastError = (e as Error).message;
    return null;
  }
}

export async function redisSetJson(key: string, value: unknown, ttlMs: number): Promise<void> {
  const c = redis();
  if (!c || !redisReady()) return;
  try {
    await c.set(key, JSON.stringify(value ?? null), "PX", Math.max(1, Math.round(ttlMs)));
  } catch (e) {
    state.lastError = (e as Error).message;
  }
}

export async function redisDel(key: string): Promise<void> {
  const c = redis();
  if (!c || !redisReady()) return;
  try {
    await c.del(key);
  } catch {
    /* best effort */
  }
}

// Raw string get/set — used for the shared feed snapshot mirror, whose value is
// ALREADY a serialised JSON body. Wrapping it through redisSetJson would
// JSON-encode the string a second time (escaping every quote → ~2× the bytes +
// a needless re-parse on read). For a 10 000-node body on the hot path that tax
// matters, so the mirror stores/reads the bytes verbatim.
export async function redisSetString(key: string, value: string, ttlMs: number): Promise<void> {
  const c = redis();
  if (!c || !redisReady()) return;
  try {
    await c.set(key, value, "PX", Math.max(1, Math.round(ttlMs)));
  } catch (e) {
    state.lastError = (e as Error).message;
  }
}

export async function redisGetString(key: string): Promise<string | null> {
  const c = redis();
  if (!c || !redisReady()) return null;
  try {
    const raw = await c.get(key);
    return typeof raw === "string" ? raw : null;
  } catch (e) {
    state.lastError = (e as Error).message;
    return null;
  }
}

export function redisPublish(channel: string, payload: unknown): void {
  const c = redis();
  if (!c || !redisReady()) return;
  try {
    void c.publish(channel, JSON.stringify(payload ?? null));
  } catch {
    /* best effort */
  }
}

export function redisSubscribe(channel: string, onMessage: (payload: any) => void): void {
  const sub = redisSubscriber();
  if (!sub) return;
  try {
    void sub.subscribe(channel);
    sub.on("message", (ch: string, raw: string) => {
      if (ch !== channel) return;
      try {
        onMessage(JSON.parse(raw));
      } catch {
        /* malformed payload */
      }
    });
  } catch {
    /* best effort */
  }
}