import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import { panelTrafficBuckets } from "./traffic";

export function getTrafficTotals(request: Request): Response {
  const denied = requireAdmin(request);
  if (denied) return denied;
  const nodeId = new URL(request.url).searchParams.get("nodeId");
  let rxBytes = 0;
  let txBytes = 0;
  let nicRxBytes = 0;
  let nicTxBytes = 0;
  for (const bucket of panelTrafficBuckets("100y", nodeId)) {
    rxBytes += bucket.rxBytes || 0;
    txBytes += bucket.txBytes || 0;
    nicRxBytes += bucket.nicRxBytes ?? 0;
    nicTxBytes += bucket.nicTxBytes ?? 0;
  }
  return Response.json(
    {
      rxBytes: nicRxBytes > 0 ? nicRxBytes : rxBytes,
      txBytes: nicTxBytes > 0 ? nicTxBytes : txBytes,
      vpnRxBytes: rxBytes,
      vpnTxBytes: txBytes,
    },
    { headers: { "cache-control": "no-store" } },
  );
}

export const Route = createFileRoute("/api/traffic/totals")({
  server: {
    handlers: {
      GET: ({ request }) => getTrafficTotals(request),
    },
  },
});
