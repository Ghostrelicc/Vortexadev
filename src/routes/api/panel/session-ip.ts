import { createFileRoute } from "@tanstack/react-router";

import { requireAdmin } from "@/lib/panel-security";

/** Return the address the panel received for this authenticated admin session.
 * Reverse proxies normally supply CF-Connecting-IP or X-Forwarded-For; never
 * trust a later comma-separated hop selected by the browser. */
function sessionIp(request: Request): string {
  const raw = request.headers.get("cf-connecting-ip")
    || request.headers.get("x-real-ip")
    || request.headers.get("x-forwarded-for")?.split(",")[0]
    || "";
  const ip = raw.trim();
  return /^[0-9a-f:.]+$/i.test(ip) ? ip : "";
}

export const Route = createFileRoute("/api/panel/session-ip")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const ip = sessionIp(request);
        return Response.json({ ok: Boolean(ip), ip, error: ip ? undefined : "ip_unavailable" });
      },
    },
  },
});
