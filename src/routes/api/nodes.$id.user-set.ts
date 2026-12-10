// Panel-side mirror of a node's authoritative user set.
//
// Bug B: the browser pusher computed the full set and POSTed it here, but the
// endpoint did not exist — so `writeNodeUserSet()` was never called, the
// heartbeat fallback never had anything to send, and a node that missed a
// direct RPC drifted forever. This route closes that loop: whoever computes a
// set (browser or the server-side pusher) records it here, and the heartbeat
// handler hands it back to any node whose `usersRev` is stale.

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireAdmin } from "@/lib/panel-security";
import { writeNodeUserSet, readNodeUserSet } from "@/lib/heartbeat/user-sets.server";

const Body = z.object({
  xray: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
  ssh: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
  zivpn: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
  wireguard: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
  mtproto: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
  policy: z.unknown().optional(),
});

export const Route = createFileRoute("/api/nodes/$id/user-set")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const set = readNodeUserSet(params.id);
        return Response.json({ ok: true, usersRev: set?.rev ?? "", at: set?.at ?? 0 });
      },
      POST: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return Response.json({ ok: false, error: "invalid body" }, { status: 400 });
        }
        const { rev } = writeNodeUserSet(params.id, {
          xray: parsed.data.xray ?? [],
          ssh: parsed.data.ssh ?? [],
          zivpn: parsed.data.zivpn ?? [],
          wireguard: parsed.data.wireguard ?? [],
          mtproto: parsed.data.mtproto ?? [],
          policy: (parsed.data.policy ?? null) as Record<string, unknown> | null,
        });
        return Response.json({ ok: true, usersRev: rev });
      },
    },
  },
});
