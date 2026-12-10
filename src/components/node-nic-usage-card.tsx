// Per-node NIC usage explorer — renders the shared UsageExplorerCard design so
// node NIC traffic and per-user traffic look identical across the panel.
//
// Numbers come from the hourly heartbeat buckets (fleet-history-store) and are
// PHYSICAL NIC bytes only. Buckets without NIC counters are skipped — never
// backfilled from the VPN payload ledger, which is what made this card mirror
// the "VPN traffic" figure on newly added nodes.

import { useMemo } from "react";
import { HardDrive } from "lucide-react";
import { UsageExplorerCard, type UsageRow } from "@/components/usage-explorer-card";
import { useNodeHistory, absorbServerNodeHistory, nicBucketBytes, type FleetBucket } from "@/lib/fleet-history-store";
import type { NodeRow } from "@/lib/nodes-store";
import { useServerNodeHistoryQuery } from "@/lib/panel-queries";

export type NicSpan = "day" | "week" | "month" | "all";

export function NodeNicUsageCard({
  node,
  vpsRxBytes = 0,
  vpsTxBytes = 0,
}: {
  node: NodeRow;
  /** Panel-persisted all-time NIC counters from the latest heartbeat. */
  vpsRxBytes?: number;
  vpsTxBytes?: number;
}) {
  const { history } = useNodeHistory(node.id);

  // Panel-accrued hourly buckets, via the shared query cache. Twenty of these
  // cards on one page now issue one request per node id (deduped), cancelled
  // automatically when the page unmounts.
  const { data: server, dataUpdatedAt: rev } = useServerNodeHistoryQuery(node.id, 20_000);
  useMemo(() => {
    if (server) absorbServerNodeHistory(server as Record<string, FleetBucket[]>);
  }, [server]);
  const rows: UsageRow[] = useMemo(
    () =>
      history.flatMap((r) => {
        const nic = nicBucketBytes(r);
        return nic ? [{ t: r.t, rx: nic.rx, tx: nic.tx }] : [];
      }),
    [history, rev],
  );

  const limitBytes = Math.max(0, Number(node.trafficLimitGiB) || 0) * 1024 ** 3;
  const allTime = Math.max(0, Number(vpsRxBytes) || 0) + Math.max(0, Number(vpsTxBytes) || 0);

  return (
    <UsageExplorerCard
      title={`NIC usage · ${node.id}`}
      badge="wire traffic (rx + tx)"
      icon={HardDrive}
      rows={rows}
      limitBytes={limitBytes}
      allTimeBytes={allTime}
      totalLabel="NIC total"
      capEmptyHint="set a TB cap in the NIC usage tab"
    />
  );
}
