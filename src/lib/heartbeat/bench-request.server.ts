// "Run benchmark" requests for remote nodes.
//
// The panel never runs a speed test on a node. Pressing "Run benchmark" only
// stores a request id here; the next heartbeat reply carries it as
// `benchRequest`, the node runs its own ~2 min test and reports the result in
// a later beat (`bench.reqId` echoes the id once it is done).
import { kvGet, kvPut } from "@/lib/panel-store.server";

const KEY = "nodeBenchReq.v1";
/** A request the node never picked up stops being re-sent after this. */
const REQ_TTL_MS = 30 * 60_000;

type Req = { id: string; at: number };

function readAll(): Record<string, Req> {
  const v = kvGet(KEY);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Req>) : {};
}

export function requestBench(nodeId: string, now = Date.now()): Req {
  const all = readAll();
  const req = { id: `b${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`, at: now };
  all[nodeId] = req;
  kvPut(KEY, all);
  return req;
}

/** The request id to put in this node's heartbeat reply, if any. */
export function benchRequestFor(nodeId: string, reportedReqId: unknown, now = Date.now()): string | null {
  const req = readAll()[nodeId];
  if (!req || now - req.at > REQ_TTL_MS) return null;
  if (String(reportedReqId ?? "") === req.id) return null; // node already did it
  return req.id;
}
