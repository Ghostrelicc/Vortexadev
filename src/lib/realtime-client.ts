// Phase 4 — client side of the push channel.
//
// One EventSource per browser tab, shared by every hook that subscribes. When
// the stream is live, screens stop polling: `useRealtime()` reports
// `connected`, and callers gate their refetch interval on it.
//
// Browser-only by construction: `connect()` is never called during SSR — the
// hook opens the stream from an effect.

export type RealtimeKind =
  | "node.status"
  | "node.usage"
  | "user.usage"
  | "fleet.alert"
  | "support.changed"
  | "config.changed"
  | "ping";

export interface RealtimeEvent {
  kind: RealtimeKind;
  at: number;
  data: Record<string, unknown>;
}

type Listener = (event: RealtimeEvent) => void;

const listeners = new Set<Listener>();
const statusListeners = new Set<(connected: boolean) => void>();

let source: EventSource | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let attempts = 0;
let connected = false;

function setConnected(v: boolean) {
  if (connected === v) return;
  connected = v;
  for (const fn of statusListeners) fn(v);
}

export function isRealtimeConnected(): boolean {
  return connected;
}

// Background tabs give their stream back. Every open panel tab used to keep
// its own EventSource forever; over plain HTTP/1.1 the browser allows only ~6
// connections per site, so a few idle tabs starved every new page load in the
// same browser ("it won't open until I use another browser").
const HIDDEN_RELEASE_MS = 20_000;
// The server pings regularly; a stream that goes silent is dead even when the
// browser has not noticed yet, and it still occupies a connection.
const SILENT_STREAM_MS = 75_000;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
let watchdog: ReturnType<typeof setInterval> | null = null;
let lastFrameAt = 0;
let visibilityHooked = false;

function hookVisibility() {
  if (visibilityHooked || typeof document === "undefined") return;
  visibilityHooked = true;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (hiddenTimer || !source) return;
      hiddenTimer = setTimeout(() => {
        hiddenTimer = null;
        if (document.hidden) dropSource();
      }, HIDDEN_RELEASE_MS);
    } else {
      if (hiddenTimer) { clearTimeout(hiddenTimer); hiddenTimer = null; }
      if (!source && listeners.size > 0) {
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        attempts = 0;
        connect();
      }
    }
  });
}

function dropSource() {
  source?.close();
  source = null;
  if (watchdog) { clearInterval(watchdog); watchdog = null; }
  setConnected(false);
}

function connect() {
  if (typeof window === "undefined" || source || retryTimer || listeners.size === 0) return;
  hookVisibility();
  if (typeof document !== "undefined" && document.hidden) return;
  try {
    const es = new EventSource("/api/v2/stream", { withCredentials: true });
    source = es;

    lastFrameAt = Date.now();
    if (watchdog) clearInterval(watchdog);
    watchdog = setInterval(() => {
      if (source !== es) return;
      if (Date.now() - lastFrameAt > SILENT_STREAM_MS) {
        dropSource();
        connect();
      }
    }, 15_000);

    const handle = (e: MessageEvent) => {
      lastFrameAt = Date.now();
      try {
        const event = JSON.parse(e.data) as RealtimeEvent;
        if (event.kind === "ping") setConnected(true);
        for (const fn of listeners) fn(event);
      } catch {
        /* malformed frame */
      }
    };

    es.onopen = () => {
      lastFrameAt = Date.now();
      attempts = 0;
      setConnected(true);
    };
    es.onmessage = handle;
    for (const kind of ["node.status", "node.usage", "user.usage", "fleet.alert", "config.changed", "support.changed", "ping"]) {
      es.addEventListener(kind, handle as EventListener);
    }
    es.onerror = () => {
      // EventSource retries by itself, but only forever on the same cadence.
      // Close and back off so a panel behind a dead proxy stops hammering.
      if (source !== es) return;
      dropSource();
      if (listeners.size === 0) return;
      attempts += 1;
      const base = Math.min(2_000 * 2 ** (attempts - 1), 30_000);
      const delay = Math.max(1_000, base + base * 0.2 * (Math.random() * 2 - 1));
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };
  } catch {
    source = null;
    setConnected(false);
  }
}

function disconnect() {
  dropSource();
  if (hiddenTimer) {
    clearTimeout(hiddenTimer);
    hiddenTimer = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  setConnected(false);
}

/** Throw away the current stream and open a fresh one right now. Used after
 *  a network change: a stream opened over the old route can stay "open" in the
 *  browser while nothing will ever arrive on it. */
export function reconnectRealtime(): void {
  if (typeof window === "undefined") return;
  dropSource();
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  attempts = 0;
  if (listeners.size > 0) connect();
}

/** Subscribe to push events. Returns an unsubscribe function. */
export function subscribeRealtime(fn: Listener): () => void {
  listeners.add(fn);
  connect();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) disconnect();
  };
}

export function onRealtimeStatus(fn: (connected: boolean) => void): () => void {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}
