// Signed heartbeat endpoint (thin route). Signature verification, ledger
// accrual, IP enforcement, hourly buckets and the feed snapshot all live in
// src/lib/heartbeat/* since Phase A — this file only wires HTTP verbs.
import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { handleBeatRequest } from "@/lib/heartbeat/handler";
import { getFeedSnapshot, getNodeFeedSlice, getSharedFeedBody, getSharedFeedLight, ownsFeed, preparedFeedBody, projectNodeSlice, wsSubs } from "@/lib/heartbeat/feed-snapshot.server";
import { purgeUsage } from "@/lib/heartbeat/purge.server";

// Back-compat surface: existing consumers still import these from this path.
export type { NodeUserSet, NodeNic, NodeServiceState, NodeSession, ArchivedUsage, NodeHourlyBucket, NodeEvent, UserSeries } from "@/lib/heartbeat/types";
export { readBeats, readUserTotals, readUserTotalsByProto, readArchivedUsage, readNodeEvents, getFeedSnapshot, preparedFeedBody, broadcastWS } from "@/lib/heartbeat/feed-snapshot.server";
export { fleetBlocks, readFleetIps } from "@/lib/heartbeat/ip-enforcement.server";
export { readUserSeries, readUserDaily, readNodeHourly, readRetiredHourly, ingestNodeDelta } from "@/lib/heartbeat/usage-hourly.server";
export { readArchivedByNode } from "@/lib/heartbeat/usage-ledger.server";
export { writeNodeUserSet, readNodeUserSet } from "@/lib/heartbeat/user-sets.server";
export { beatAck, handleBeatRequest } from "@/lib/heartbeat/handler";
export { processBeat } from "@/lib/heartbeat/process-beat.server";
export { ingestSshUsage, syncMasterUserUsage } from "@/lib/heartbeat/ssh-ingest.server";
export { purgeUsage } from "@/lib/heartbeat/purge.server";

export const Route = createFileRoute("/api/public/node-heartbeat")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        // Admin gate FIRST, before the WebSocket upgrade. The live feed carries
        // the whole fleet snapshot (nodes, presence, per-account usage), so an
        // unauthenticated socket used to hand a stranger the same data the
        // polling path refuses. Both paths are admin-only now.
        const _bad = requireAdmin(request);
        if (_bad) return _bad;

        // WebSocket logic for Cloudflare / environments with WebSocketPair
        if (request.headers.get("Upgrade") === "websocket") {
          const g = globalThis as any;
          const pair = g.WebSocketPair ? new g.WebSocketPair() : null;
          if (pair) {
            const [client, server] = [pair[0], pair[1]];
            server.accept();
            wsSubs.add(server);
            server.addEventListener("close", () => wsSubs.delete(server));
            // Prepared/cached body — a new tab costs no extra serialisation.
            server.send(preparedFeedBody());

            return new Response(null, { status: 101, webSocket: client } as any);
          }
          // If no WebSocketPair (Node.js/VPS), we must refuse the upgrade
          // to force the client into the polling fallback (HTTP 426).
          return new Response("Upgrade Required", { status: 426 });
        }

        // Regular GET (polling) logic
        const url = new URL(request.url);
        const clientRev = Number(url.searchParams.get("rev") || 0);
        // Per-node read: constant-size payload, independent of fleet size, so
        // a page that shows one node never pays for the whole fleet.
        const only = (url.searchParams.get("node") || "").trim();

        // Scaled ROLE=web replica (or clustered web worker): this process never
        // ran processBeat, so its Maps are empty and a local build would serve a
        // blank fleet. Serve the ingest owner's snapshot mirrored through Redis
        // instead. If the mirror is cold (Redis down / not yet warm) every helper
        // returns null and we fall through to the local build below — exactly
        // today's single-VPS behaviour, never an error. On single-VPS (queue
        // off) ownsFeed() is always true, so this whole block is skipped.
        if (!ownsFeed()) {
          const light = await getSharedFeedLight();
          if (only) {
            if (light && clientRev && clientRev === light.rev) {
              const slice = projectNodeSlice(light as any, only);
              return Response.json({
                rev: light.rev,
                node: only,
                unchanged: true,
                presence: slice.presence,
                nodeStatus: slice.nodeStatus,
                syncedAt: light.syncedAt,
              });
            }
            const shared = await getSharedFeedBody();
            if (shared) {
              const slice = projectNodeSlice(JSON.parse(shared), only);
              return Response.json(slice, { headers: { "cache-control": "no-store" } });
            }
          } else {
            if (light && clientRev && clientRev === light.rev) {
              return Response.json({
                rev: light.rev,
                unchanged: true,
                presence: light.presence,
                nodeStatus: light.nodeStatus,
                syncedAt: light.syncedAt,
              });
            }
            const shared = await getSharedFeedBody();
            if (shared) {
              // Verbatim owner bytes — no re-serialisation on the replica.
              return new Response(shared, {
                headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
              });
            }
          }
          // Mirror cold → fall through to the local build (degraded, still valid).
        }

        if (only) {
          const slice = getNodeFeedSlice(only);
          if (clientRev && clientRev === slice.rev) {
            return Response.json({
              rev: slice.rev,
              node: slice.node,
              unchanged: true,
              presence: slice.presence,
              nodeStatus: slice.nodeStatus,
              syncedAt: slice.syncedAt,
            });
          }
          return Response.json(slice, { headers: { "cache-control": "no-store" } });
        }

        const snapshot = getFeedSnapshot();
        if (clientRev && clientRev === snapshot.rev) {
          return Response.json({
            rev: snapshot.rev,
            unchanged: true,
            presence: snapshot.presence,
            nodeStatus: snapshot.nodeStatus,
            syncedAt: snapshot.syncedAt,
          });
        }
        // Serve the prepared body so N polling tabs share one serialisation.
        return new Response(preparedFeedBody(), {
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        });
      },

      POST: async ({ request }) => handleBeatRequest(request),

      // Purge everything the server holds for a deleted node or user.
      DELETE: async ({ request }) => purgeUsage(request),
    },
  },
});
