import { panelShuttingDown } from "@/lib/panel-store.server";
import "@/lib/heartbeat/bootstrap.server";
import { realityAckFor } from "@/lib/reality-keys.server";
import { buildBannerBundle, getBannerRev } from "@/lib/banner-store";
import { guardBeat } from "@/lib/heartbeat/guard.server";
import { acceptsGzipUplink, getNodeSecret } from "@/lib/panel-security";
import { usersFragment } from "@/lib/node-seal.server";
import {
  noteInlineBeat,
  noteRejectedBeat,
  observeIngest,
} from "@/lib/heartbeat/ingest-metrics.server";
import { fleetBlocks, ipBansFor } from "@/lib/heartbeat/ip-enforcement.server";
import { ipStrikePolicy } from "@/lib/ip-strike-policy.server";
import { banSafeIps } from "@/lib/admin-ip-guard";
import { processBeat } from "@/lib/heartbeat/process-beat.server";
import { rev } from "@/lib/heartbeat/state.server";
import type { Beat } from "@/lib/heartbeat/types";
import { readNodeUserSet } from "@/lib/heartbeat/user-sets.server";
import { benchRequestFor } from "@/lib/heartbeat/bench-request.server";
import { confirmAppliedFromHeartbeat } from "@/lib/node-applied-store.server";
import { enqueue } from "@/lib/queue.server";
import { publishRealtime } from "@/lib/realtime.server";
import { queueEnabled } from "@/lib/runtime-flags.server";
import { getNodePin, setNodePin } from "@/routes/api/public/node-handshake";


// ─────────────────────────────────────────────────────────────────────────
// Heartbeat processing, split into a fast path and a heavy path (Phase 3).
//
//   handleBeatRequest() — verify signature, parse, tombstone guard, then
//     either enqueue the beat (PANEL_QUEUE=1) or process it inline.
//   processBeat()       — ALL the heavy work, unchanged: ledger merge, series,
//     usage journal, hourly accrual, IP registry, fleet sync/automation.
//   beatAck()           — the response contract the node agents expect, built
//     from current panel state so it is identical either way.
//
// The wire format (request AND response) is byte-for-byte what
// node/agent/heartbeat.py + rpc.py already speak — no agent update needed.

export function beatAck(body: Beat): Record<string, unknown> {
  const nodeId = String(body.nodeId ?? "");
  if (body.fingerprint) setNodePin(nodeId, body.fingerprint, body.agentPort, body.version, body.nodeUuid);
  const userSet = readNodeUserSet(nodeId);
  const sendUsers = Boolean(userSet && String(body.usersRev ?? "") !== userSet.rev);
  // Queue mode answers the node from THIS process while the worker does the
  // heavy work elsewhere. The confirmation must be recorded here too, or a
  // remote node that really applied the set stays "never confirmed" forever.
  if (userSet && !sendUsers && String(body.usersRev ?? "")) {
    try {
      confirmAppliedFromHeartbeat(nodeId, userSet.users as never, body.usersFailed);
    } catch {
      /* bookkeeping must never fail a heartbeat */
    }
  }
  const bannerRev = getBannerRev();
  const sendBanner = Boolean(bannerRev && String(body.bannerRev ?? "") !== bannerRev);
  const bannerBundle = sendBanner
    ? buildBannerBundle(nodeId, [
        ...(userSet?.users.ssh ?? []),
        ...(userSet?.users.xray ?? []),
        ...(userSet?.users.zivpn ?? []),
      ])
    : null;
  let realityAck: Record<string, unknown> | null = null;
  try {
    realityAck = realityAckFor(nodeId, body.realityRev);
  } catch {
    /* never fail a heartbeat over key delivery */
  }
  return {
    ok: true,
    rev: rev.v,
    paired: Boolean(getNodePin(nodeId)?.fingerprint),
    ipBans: ipBansFor(nodeId),
    ipBanMinutes: ipStrikePolicy().banMinutes,
    ipBanSafe: banSafeIps(ipStrikePolicy().safeIps),
    forceBlock: fleetBlocks(),
    ...(() => {
      const b = benchRequestFor(nodeId, (body.bench as { reqId?: unknown } | null | undefined)?.reqId);
      return b ? { benchRequest: b } : {};
    })(),
    // Capability advertisement (Phase F): the agent may gzip its request body;
    // the web front door inflates it before the HMAC check. Always present on an
    // updated panel so agents can track it live. PANEL_ACCEPT_GZIP=0 → false.
    acceptGzip: acceptsGzipUplink(),
    ...(sendUsers && userSet ? usersFragment(nodeId, getNodeSecret(nodeId), body.caps, userSet.rev, userSet.users) : {}),
    ...(bannerBundle ? { banner: bannerBundle } : {}),
    ...(realityAck ? { realityKeys: realityAck } : {}),
  };
}

/** Tell connected admin screens that this node's usage was just booked. */
export function publishBeatProcessed(nodeId: unknown): void {
  const id = typeof nodeId === "string" ? nodeId : "";
  publishRealtime("node.usage", { nodeId: id, at: Date.now() });
  publishRealtime("user.usage", { nodeId: id, at: Date.now() });
}

export async function handleBeatRequest(request: Request): Promise<Response> {
  // Item E — the synchronous ingest path is measured, not assumed cheap:
  // at 1,000 nodes x one beat / 3.5s this runs ~300x/s per replica.
  const t0 = performance.now();
  // Restarting: refuse BEFORE accruing anything. The node's next beat carries
  // its cumulative totals, so the restarted panel credits every byte.
  if (panelShuttingDown()) {
    return Response.json({ ok: false, error: "restarting" }, { status: 503, headers: { "retry-after": "3" } });
  }
  const rawBody = await request.text();

  // Phase 3 — signature, replay window, parse and tombstone policy all live
  // in src/lib/heartbeat/guard.server.ts now. This handler only routes.
  const guarded = guardBeat(request, rawBody);
  observeIngest("guard", performance.now() - t0);
  if (!guarded.ok) {
    noteRejectedBeat();
    return guarded.response;
  }
  const body = guarded.body as Beat;

  // Phase 4 — push the cheap part immediately: every connected admin session
  // learns this node is alive without waiting for the heavy processing, and
  // without polling. The payload is a patch, never a snapshot.
  publishRealtime("node.status", {
    nodeId: body.nodeId,
    liveStatus: "online",
    lastSeenAt: Date.now(),
    version: typeof body.version === "string" ? body.version : undefined,
  });

  // Phase 3 — offload. The HTTP handler stops here: the heavy ledger /
  // IP-strike / fleet-sync work is done by the queue worker. If the queue
  // is off or Redis is unreachable, enqueue() runs the SAME processor
  // inline, so a beat is never dropped.
  if (queueEnabled()) {
    const tDispatch = performance.now();
    void enqueue("node-heartbeat", { body }).catch((e) => {
      console.warn(`[node-heartbeat] queue dispatch failed: ${(e as Error).message}`);
    });
    observeIngest("dispatch", performance.now() - tDispatch);
    const tAck = performance.now();
    const ack = beatAck(body);
    observeIngest("ack", performance.now() - tAck);
    observeIngest("total", performance.now() - t0);
    return Response.json(ack);
  }
  noteInlineBeat();
  const res = Response.json(await processBeat(body));
  // Same announcement the queue worker makes after processing a beat. The
  // inline path (single-server installs, the default) never sent it, so open
  // screens waited for their slow safety-net refresh instead of updating live.
  publishBeatProcessed(body.nodeId);
  observeIngest("total", performance.now() - t0);
  return res;
}
