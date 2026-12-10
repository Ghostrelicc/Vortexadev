// Global concurrency budget for browser requests made to the panel origin.
//
// Browsers commonly allow only ~6 concurrent HTTP/1.1 connections per origin.
// The app also keeps two long-lived same-origin pipes open (EventSource and a
// WebSocket), so short reads and long node RPCs must share the remaining budget
// instead of each gate assuming it owns the whole browser pool.
// 3 reads + 1 RPC + 2 persistent streams = the browser's ~6 HTTP/1.1 slots.
// Keep this in sync with rpc-gate.ts's documented one-RPC budget.
//
// HTTP/2 and HTTP/3 (what Cloudflare and modern nginx serve) multiplex every
// request over ONE connection, so that 6-connection limit does not exist.
// Keeping the HTTP/1.1 budget there queued the ~30 reads a fresh login fires
// behind 3 slots: cards sat on "0 B" until their turn came (or the 20 s slot
// wait expired and the query retried), which read as "no data for a minute".
function multiplexedConnection(): boolean {
  try {
    if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") return false;
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const proto = String(nav?.nextHopProtocol ?? "").toLowerCase();
    return proto === "h2" || proto === "h3" || proto.startsWith("h3-");
  } catch {
    return false;
  }
}
const WIDE = typeof window !== "undefined" && multiplexedConnection();
/** True when the page runs over HTTP/2 or HTTP/3 (many parallel reads are cheap). */
export function isWideConnection(): boolean {
  return WIDE;
}
const READ_SLOTS = WIDE ? 12 : 3;
const RPC_SLOTS = 1;
const TOTAL_SLOTS = READ_SLOTS + RPC_SLOTS;
// Low-priority reads get a small share. Priority can only choose the next
// queued request; it cannot preempt a request already on the wire. Reserving
// normal read slots keeps newly mounted pages responsive even when a
// background snapshot happens to be slow.
const LOW_PRIORITY_SLOTS = WIDE ? 3 : 1;
const HEAVY_RPC_SLOTS = 1;
const SLOT_WAIT_TIMEOUT_MS = 20_000;

export class ConnectionSlotTimeoutError extends Error {
  constructor(message = "Timed out waiting for a connection slot") {
    super(message);
    this.name = "ConnectionSlotTimeoutError";
  }
}

type Waiter = {
  kind: "read" | "rpc";
  lowPriority?: boolean;
  heavy?: boolean;
  run: () => void;
  reject: (reason: unknown) => void;
  signal?: AbortSignal | null;
  onAbort?: () => void;
  timer?: ReturnType<typeof setTimeout>;
};

let active = 0;
let activeReads = 0;
let activeLowPriority = 0;
let activeRpc = 0;
let activeHeavyRpc = 0;
let lowPriorityDepth = 0;
const normalQueue: Waiter[] = [];
const lowQueue: Waiter[] = [];
const rpcQueue: Waiter[] = [];

function detach(waiter: Waiter): void {
  if (waiter.timer) clearTimeout(waiter.timer);
  waiter.signal?.removeEventListener("abort", waiter.onAbort!);
}

function removeQueued(waiter: Waiter): boolean {
  const queue = waiter.kind === "rpc" ? rpcQueue : waiter.lowPriority ? lowQueue : normalQueue;
  const index = queue.indexOf(waiter);
  if (index < 0) return false;
  queue.splice(index, 1);
  detach(waiter);
  return true;
}

function reserve(waiter: Waiter): void {
  active += 1;
  if (waiter.kind === "rpc") {
    activeRpc += 1;
    if (waiter.heavy) activeHeavyRpc += 1;
  } else {
    activeReads += 1;
    if (waiter.lowPriority) activeLowPriority += 1;
  }
  detach(waiter);
  waiter.run();
}

function canRunRpc(waiter: Waiter): boolean {
  return (
    active < TOTAL_SLOTS &&
    activeRpc < RPC_SLOTS &&
    (!waiter.heavy || activeHeavyRpc < HEAVY_RPC_SLOTS)
  );
}

function pumpReads(): boolean {
  let started = false;
  while (active < TOTAL_SLOTS && activeReads < READ_SLOTS) {
    const normal = normalQueue.shift();
    const waiter = normal ?? (activeLowPriority < LOW_PRIORITY_SLOTS ? lowQueue.shift() : undefined);
    if (!waiter) break;
    reserve(waiter);
    started = true;
  }
  return started;
}

function pumpRpc(): boolean {
  let started = false;
  for (let i = 0; i < rpcQueue.length && active < TOTAL_SLOTS && activeRpc < RPC_SLOTS; ) {
    const waiter = rpcQueue[i]!;
    if (!canRunRpc(waiter)) {
      i += 1;
      continue;
    }
    rpcQueue.splice(i, 1);
    reserve(waiter);
    started = true;
  }
  return started;
}

function pump() {
  let progressed = true;
  while (progressed && active < TOTAL_SLOTS) {
    // Page-visible reads go first, but RPCs have their own sub-limit and the
    // shared cap leaves room for the app's persistent EventSource/WebSocket.
    progressed = pumpReads();
    progressed = pumpRpc() || progressed;
    // If only low-priority reads remain, let them use their one read slot.
    progressed = pumpReads() || progressed;
  }
}

function acquire(
  kind: "read" | "rpc",
  opts: { lowPriority?: boolean; heavy?: boolean; signal?: AbortSignal | null },
): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const { signal } = opts;
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("The request was aborted", "AbortError"));
      return;
    }
    let released = false;
    const waiter: Waiter = {
      kind,
      lowPriority: opts.lowPriority,
      heavy: opts.heavy,
      reject,
      run: () => {
        const release = () => {
          if (released) return;
          released = true;
          active = Math.max(0, active - 1);
          if (kind === "rpc") {
            activeRpc = Math.max(0, activeRpc - 1);
            if (opts.heavy) activeHeavyRpc = Math.max(0, activeHeavyRpc - 1);
          } else {
            activeReads = Math.max(0, activeReads - 1);
            if (opts.lowPriority) activeLowPriority = Math.max(0, activeLowPriority - 1);
          }
          pump();
        };
        resolve(release);
      },
    };
    waiter.onAbort = () => {
      if (!removeQueued(waiter)) return;
      reject(signal?.reason ?? new DOMException("The request was aborted", "AbortError"));
    };
    waiter.timer = setTimeout(() => {
      if (!removeQueued(waiter)) return;
      reject(new ConnectionSlotTimeoutError());
    }, SLOT_WAIT_TIMEOUT_MS);
    (waiter.timer as unknown as { unref?: () => void }).unref?.();
    signal?.addEventListener("abort", waiter.onAbort, { once: true });

    if (kind === "rpc") rpcQueue.push(waiter);
    else if (opts.lowPriority) lowQueue.push(waiter);
    else normalQueue.push(waiter);
    pump();
  });
}

/** Acquire one of the shared ordinary-read slots. */
export function acquireReadSlot(
  forceLowPriority = false,
  signal?: AbortSignal | null,
): Promise<() => void> {
  return acquire("read", { lowPriority: forceLowPriority || lowPriorityDepth > 0, signal });
}

/** Acquire one of the shared node-RPC slots. Internal to rpc-gate. */
export function acquireRpcSlot(
  heavy = false,
  signal?: AbortSignal | null,
): Promise<() => void> {
  return acquire("rpc", { heavy, signal });
}

/** Mark reads started synchronously by `run` as background work. */
export function tagLowPriority<T>(run: () => T): T {
  lowPriorityDepth += 1;
  try {
    return run();
  } finally {
    lowPriorityDepth -= 1;
  }
}

/** Queue depth, for debugging/telemetry. */
export function requestGateStats() {
  return {
    active: activeReads,
    activeLowPriority,
    queued: normalQueue.length + lowQueue.length,
    normalQueued: normalQueue.length,
    lowQueued: lowQueue.length,
    sharedActive: active,
    sharedCapacity: TOTAL_SLOTS,
  };
}

/** RPC queue depth, for rpc-gate's public stats surface. */
export function rpcSlotStats() {
  return {
    active: activeRpc,
    activeHeavy: activeHeavyRpc,
    queued: rpcQueue.length,
    sharedActive: active,
    sharedCapacity: TOTAL_SLOTS,
  };
}
