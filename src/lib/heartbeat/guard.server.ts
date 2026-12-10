// Phase 3 — the front half of a heartbeat, lifted out of the 2.8k-line
// handler so it can be unit-tested on its own (PROMPT.md §5.4).
//
// Responsibility: decide whether a POSTed beat may be processed at all.
//   1. HMAC signature + replay window (delegated to panel-security).
//   2. JSON parse + nodeId presence.
//   3. Tombstone check — a node the admin deleted keeps beating; refuse it
//      unless the agent reports a NEW stable uuid (a genuine reinstall).
//
// It performs exactly one side effect: reviving a tombstoned node that has
// been reinstalled. Everything else is a pure decision.

import { verifyNodeHmac } from "@/lib/panel-security";
import { getTombstone, reviveNode } from "@/lib/node-tombstone.server";

export interface BeatBody {
  nodeId?: string;
  nodeUuid?: string;
  [key: string]: unknown;
}

export type BeatGuardResult =
  | { ok: true; body: BeatBody; rawBody: string; nodeUuid: string }
  | { ok: false; response: Response };

/** Parse once. The previous version parsed the body twice per beat (once to
 *  peek nodeId for the HMAC lookup, once for real); at ~300 beats/sec with
 *  10-100 KB bodies JSON.parse — not the HMAC — was the dominant CPU cost of
 *  the synchronous ingest path (PROMPT.md §9, item E). */
function parseBeat(rawBody: string): BeatBody | null {
  try {
    return JSON.parse(rawBody) as BeatBody;
  } catch {
    return null;
  }
}

/** Verify signature, parse, and apply the tombstone policy. */
export function guardBeat(request: Request, rawBody: string): BeatGuardResult {
  const parsed = parseBeat(rawBody);
  const peekId = String(parsed?.nodeId ?? "");

  const bad = verifyNodeHmac(request, rawBody, peekId);
  if (bad) {
    // Visibility: a node whose bearerSecret/agentPort drifted out of sync is
    // otherwise silently rejected, producing a TOTAL absence of session/IP
    // data for that node rather than just missing IPs.
    console.warn(
      `[node-heartbeat] rejected beat nodeId=${peekId || "(unknown)"} status=${bad.status}`,
    );
    return { ok: false, response: bad };
  }

  // An unparseable-but-signed body falls through to the nodeId check below.
  const body: BeatBody = parsed ?? {};
  if (!body.nodeId) {
    return { ok: false, response: new Response("missing nodeId", { status: 400 }) };
  }

  const nodeUuid =
    typeof body.nodeUuid === "string" && body.nodeUuid.trim() ? body.nodeUuid.trim() : "";

  const tomb = getTombstone(body.nodeId);
  if (tomb) {
    const reinstalled = !!nodeUuid && !!tomb.uuid && nodeUuid !== tomb.uuid;
    if (!reinstalled) {
      return {
        ok: false,
        response: new Response(JSON.stringify({ ok: false, error: "node deleted from panel" }), {
          status: 410,
          headers: { "Content-Type": "application/json" },
        }),
      };
    }
    reviveNode(body.nodeId);
  }

  return { ok: true, body, rawBody, nodeUuid };
}
