// Client-side concurrency gate for /api/public/node-rpc.
//
// Node RPCs share the browser-origin budget with ordinary reads. The total is
// sized in request-gate.ts as 3 read slots + 1 RPC slot + 2 persistent streams
// (EventSource + WebSocket) = the browser's ~6 HTTP/1.1 connections. Methods
// such as net.speedtest, net.probe and agent.update can hold this one RPC slot
// for tens of seconds to minutes, so extra RPCs queue client-side.

import { acquireRpcSlot, rpcSlotStats } from "./request-gate";
import { METHOD_TIMEOUT_MS, CLIENT_DEFAULT_TIMEOUT_MS } from "./node-rpc-timeouts";

/** Methods that legitimately hold a connection for tens of seconds. */
const HEAVY = new Set([
  "net.speedtest",
  "net.probe",
  "net.paths",
  "net.paths.heal",
  "agent.update",
  "agent.update_safe",
  "node.rebuild",
  "node.resync_config",
  "node.restart",
  "backup.snapshot",
  "backup.restore_latest",
  "xray.install",
  "cert.issue",
  "logs.purge",
]);

function methodOf(body: unknown): string {
  if (typeof body !== "string") return "";
  try {
    const j = JSON.parse(body) as { method?: unknown };
    return String(j?.method ?? "").toLowerCase();
  } catch {
    return "";
  }
}

/** Drop-in replacement for `rpcFetch("/api/public/node-rpc", init)` that waits for
 *  a free slot before opening a connection. */
export async function rpcFetch(
  url: string,
  init: RequestInit,
  opts: { onStart?: () => void } = {},
): Promise<Response> {
  const method = methodOf(init.body);
  const release = await acquireRpcSlot(HEAVY.has(method), init.signal);
  // Safety ceiling: a caller without its own abort signal used to hold the
  // single RPC slot forever when a node never answered, and every later node
  // action in that browser then queued behind it. The ceiling sits well above
  // the method's own deadline so legitimate long calls are never cut short.
  const ceiling = (METHOD_TIMEOUT_MS[method] ?? CLIENT_DEFAULT_TIMEOUT_MS) + 30_000;
  const ac = new AbortController();
  const abort = () => ac.abort();
  const timer = setTimeout(abort, ceiling);
  if (init.signal) {
    if (init.signal.aborted) abort();
    else init.signal.addEventListener("abort", abort, { once: true });
  }
  try {
    // Callers arm their abort deadline here, not before queueing — time spent
    // waiting for a slot must not count against the node's response budget.
    opts.onStart?.();
    const res = await fetch(url, { ...init, signal: ac.signal });
    // Read the body while still holding the slot (and the deadline), so a
    // response whose body stalls cannot keep the connection busy unseen.
    const body = await res.arrayBuffer();
    return new Response(body.byteLength ? body : null, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", abort);
    release();
  }
}

/** Queue depth, for debugging/telemetry. */
export function rpcGateStats() {
  return rpcSlotStats();
}
