import { requireAdmin } from "@/lib/panel-security";
import { createFileRoute } from '@tanstack/react-router';
import { iterateNodeHourly } from '@/lib/heartbeat/usage-hourly.server';
import type { NodeHourlyBucket } from '@/lib/heartbeat/types';

// ── Pipeline A is the source of truth for "Usage by period" ───────────────
// This used to proxy the legacy Python /system/traffic store, which for every
// remote node was only ever filled by a *browser* relay (fleet-history-store
// -> POST /system/node-traffic) running at most every 5 minutes while an admin
// tab happened to be open. Close the tab and every period card read 0 forever
// while real traffic flowed. The heartbeat handler already writes authoritative
// per-node hourly buckets server-side on every beat, so we serve those.

const HOUR = 3_600_000;

function rangeMs(range: string): number {
  const m = /^(\d+)\s*([hdwmy])$/i.exec(range.trim());
  if (!m) return 24 * HOUR;
  const n = Math.max(1, Number(m[1]));
  const unit = (m[2] ?? 'h').toLowerCase();
  const mult =
    unit === 'h' ? HOUR : unit === 'd' ? 24 * HOUR : unit === 'w' ? 7 * 24 * HOUR : unit === 'm' ? 30 * 24 * HOUR : 365 * 24 * HOUR;
  return n * mult;
}

const zero = (t: string): NodeHourlyBucket => ({
  t,
  rxBytes: 0,
  txBytes: 0,
  xrayRxBytes: 0,
  xrayTxBytes: 0,
  sshRxBytes: 0,
  sshTxBytes: 0,
  zivpnRxBytes: 0,
  zivpnTxBytes: 0,
  nicRxBytes: 0,
  nicTxBytes: 0,
});

function add(into: NodeHourlyBucket, b: NodeHourlyBucket) {
  into.rxBytes += b.rxBytes || 0;
  into.txBytes += b.txBytes || 0;
  into.xrayRxBytes += b.xrayRxBytes || 0;
  into.xrayTxBytes += b.xrayTxBytes || 0;
  into.sshRxBytes += b.sshRxBytes || 0;
  into.sshTxBytes += b.sshTxBytes || 0;
  into.zivpnRxBytes += b.zivpnRxBytes || 0;
  into.zivpnTxBytes += b.zivpnTxBytes || 0;
  into.nicRxBytes = (into.nicRxBytes ?? 0) + (b.nicRxBytes ?? 0);
  into.nicTxBytes = (into.nicTxBytes ?? 0) + (b.nicTxBytes ?? 0);
}

/** Merge the server-side hourly ledger into one sorted bucket list. */
export function panelTrafficBuckets(range: string, nodeId?: string | null): NodeHourlyBucket[] {
  const since = Date.now() - rangeMs(range);
  const byHour = new Map<string, NodeHourlyBucket>();
  for (const b of iterateNodeHourly(nodeId)) {
    const ts = new Date(b.t).getTime();
    if (!Number.isFinite(ts) || ts < since) continue;
    const key = new Date(Math.floor(ts / HOUR) * HOUR).toISOString();
    const cur = byHour.get(key) ?? zero(key);
    add(cur, b);
    byHour.set(key, cur);
  }
  return [...byHour.values()].sort((a, b) => a.t.localeCompare(b.t));
}

export const Route = createFileRoute('/api/traffic')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const url = new URL(request.url);
        const range = url.searchParams.get('range') || '24h';
        const nodeId = url.searchParams.get('nodeId');
        const buckets = panelTrafficBuckets(range, nodeId);
        return Response.json(buckets, { headers: { 'cache-control': 'no-store' } });
      }
    }
  }
});
