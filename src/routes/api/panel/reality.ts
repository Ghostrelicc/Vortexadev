// Fleet-wide REALITY keys (admin only). The private key is never returned.
//   GET  → { ok, keys: { rev, publicKey, shortId, serverName, fingerprint, updatedAt } }
//   POST → body { rotate?, privateKey?, shortId?, serverName?, fingerprint? }
// Saving bumps the rev; every node picks the new set up on its next heartbeat.

import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { realityPublic, updateRealityKeys, type RealityUpdate } from "@/lib/reality-keys.server";

const headers = { "cache-control": "no-store" };
const nodeScope = (request: Request) => new URL(request.url).searchParams.get("node");
const validScope = (scope: string | null) => scope === null || /^[A-Za-z0-9_.-]{1,64}$/.test(scope);

export const Route = createFileRoute("/api/panel/reality")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const scope = nodeScope(request);
        if (!validScope(scope)) return Response.json({ ok: false, error: "invalid node" }, { status: 400, headers });
        return Response.json({ ok: true, keys: realityPublic(scope ?? undefined) }, { headers });
      },
      POST: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const scope = nodeScope(request);
        if (!validScope(scope)) return Response.json({ ok: false, error: "invalid node" }, { status: 400, headers });
        let body: RealityUpdate & { inherit?: boolean };
        try {
          body = (await request.json()) as RealityUpdate;
        } catch {
          return Response.json({ ok: false, error: "invalid_json" }, { status: 400, headers });
        }
        const str = (v: unknown) => (typeof v === "string" ? v : undefined);
        try {
          updateRealityKeys({
            rotate: body?.rotate === true,
            privateKey: str(body?.privateKey),
            shortId: str(body?.shortId),
            serverName: str(body?.serverName),
            fingerprint: str(body?.fingerprint),
            extraShortIds: Array.isArray(body?.extraShortIds) ? body.extraShortIds.map(String) : undefined,
            extraServerNames: Array.isArray(body?.extraServerNames) ? body.extraServerNames.map(String) : undefined,
            dest: str(body?.dest),
            spiderX: str(body?.spiderX),
            xver: typeof body?.xver === "number" ? body.xver : undefined,
            maxTimeDiff: typeof body?.maxTimeDiff === "number" ? body.maxTimeDiff : undefined,
            dests: body?.dests,
            forwardToDest: typeof body?.forwardToDest === "boolean" ? body.forwardToDest : undefined,
            push: body?.push === true,
          }, scope ?? undefined, body?.inherit === true);
        } catch (e) {
          return Response.json({ ok: false, error: (e as Error).message }, { status: 400, headers });
        }
        return Response.json({ ok: true, keys: realityPublic(scope ?? undefined) }, { headers });
      },
    },
  },
});
