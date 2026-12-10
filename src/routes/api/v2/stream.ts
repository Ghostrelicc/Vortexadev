import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { subscribeRealtime, type RealtimeEvent } from "@/lib/realtime.server";

// Phase 4 — Server-Sent Events replacement for the 8 s polling loops.
//
// SSE, not WebSocket, on purpose: it survives the nginx/Cloudflare hop the
// panel already runs behind without an Upgrade dance, reconnects on its own,
// and is one-directional — which is all an admin dashboard needs.
//
//   GET /api/v2/stream            (admin-gated, text/event-stream)
//
// Every frame is a patch (`{kind, at, data}`), never a snapshot.

const HEARTBEAT_MS = 25_000;

export const Route = createFileRoute("/api/v2/stream")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        const encoder = new TextEncoder();
        let unsubscribe: (() => void) | null = null;
        let keepAlive: ReturnType<typeof setInterval> | null = null;

        const stream = new ReadableStream({
          start(controller) {
            const send = (event: RealtimeEvent) => {
              try {
                controller.enqueue(
                  encoder.encode(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`),
                );
              } catch {
                /* client vanished mid-write; cleanup runs in cancel() */
              }
            };

            // Tell the client the channel is live so it can stop polling.
            send({ kind: "ping", at: Date.now(), data: { hello: true } });

            unsubscribe = subscribeRealtime(send);

            // A real ping event (not a comment frame) keeps intermediaries from
            // closing an idle stream AND lets the browser's silent-stream
            // watchdog see the channel is alive — comment frames never reach
            // EventSource listeners.
            keepAlive = setInterval(() => {
              send({ kind: "ping", at: Date.now(), data: {} });
            }, HEARTBEAT_MS);
            (keepAlive as unknown as { unref?: () => void }).unref?.();

            request.signal?.addEventListener("abort", () => {
              unsubscribe?.();
              if (keepAlive) clearInterval(keepAlive);
              try {
                controller.close();
              } catch {
                /* already closed */
              }
            });
          },
          cancel() {
            unsubscribe?.();
            if (keepAlive) clearInterval(keepAlive);
          },
        });

        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store, no-transform",
            connection: "keep-alive",
            // nginx: never buffer an event stream.
            "x-accel-buffering": "no",
          },
        });
      },
    },
  },
});
