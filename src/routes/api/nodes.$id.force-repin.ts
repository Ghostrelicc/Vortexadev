// The node detail page's "Force re-pin" button POSTs here. The route did not
// exist, so the button always hit the SPA fallback (HTML, not JSON) and the
// stale pin was never dropped — which is why a re-issued agent certificate
// kept failing with "TLS fingerprint mismatch" on every push.
//
// Pins are per-process (web + worker each hold their own table), so clearing
// only this process is not enough: we also relay the reserved `_force_repin`
// control method through /api/public/node-rpc so the sibling process forgets
// the same pin.

import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin, internalAuthToken } from "@/lib/panel-security";
import { forceRepinNode } from "@/lib/node-repin.server";

function panelOrigin(): string {
  const port = process.env["PORT"] || process.env["PANEL_PORT"] || "8080";
  return process.env["PANEL_ORIGIN"] || `http://127.0.0.1:${port}`;
}

export const Route = createFileRoute("/api/nodes/$id/force-repin")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        const out = await forceRepinNode(params.id);

        // Best-effort cross-process clear. A failure here never invalidates the
        // local drop above.
        let relayed = false;
        try {
          const r = await fetch(`${panelOrigin()}/api/public/node-rpc`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-internal-token": internalAuthToken(),
            },
            // host/port are required by the RPC schema but unused by the control method.
            body: JSON.stringify({
              nodeId: params.id,
              host: "127.0.0.1",
              port: 8443,
              method: "_force_repin",
              payload: {},
            }),
            signal: AbortSignal.timeout(10_000),
          });
          const j = (await r.json().catch(() => ({}))) as { ok?: boolean };
          relayed = r.ok && j?.ok === true;
        } catch {
          /* sibling process unreachable — local clear still applies */
        }

        return Response.json({ ok: true, ...out, relayed });
      },
    },
  },
});
