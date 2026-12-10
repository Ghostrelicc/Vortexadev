import { createFileRoute } from '@tanstack/react-router';
import { panelTrafficBuckets } from './traffic';

// All-time interface totals for the panel box / fleet.
//
// `api.system.totals()` used to hit the legacy Python endpoint; on this panel
// there was no route at all, so every caller got a 404 (and the master node
// card reported 0 VPS bytes). The heartbeat hourly ledger already holds NIC
// deltas per node, so the all-time total is just their sum. `nodeId` scopes it
// to one node; without it the whole fleet (plus retired nodes) is summed.
export const Route = createFileRoute('/api/traffic/totals')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const nodeId = url.searchParams.get('nodeId');
        // 100 years — effectively "all time" over the retained ledger.
        const buckets = panelTrafficBuckets('100y', nodeId);
        let rxBytes = 0;
        let txBytes = 0;
        let nicRxBytes = 0;
        let nicTxBytes = 0;
        for (const b of buckets) {
          rxBytes += b.rxBytes || 0;
          txBytes += b.txBytes || 0;
          nicRxBytes += b.nicRxBytes ?? 0;
          nicTxBytes += b.nicTxBytes ?? 0;
        }
        // Prefer the physical interface counters when the node reports them;
        // fall back to the VPN sum so the figure is never blank.
        return Response.json(
          {
            rxBytes: nicRxBytes > 0 ? nicRxBytes : rxBytes,
            txBytes: nicTxBytes > 0 ? nicTxBytes : txBytes,
            vpnRxBytes: rxBytes,
            vpnTxBytes: txBytes,
          },
          { headers: { 'cache-control': 'no-store' } },
        );
      },
    },
  },
});
