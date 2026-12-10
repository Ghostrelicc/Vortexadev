import { useEffect } from "react";
import { subscribeFeed, type FeedSnapshot } from "@/lib/node-feed";
import { raiseNodeAlert, clearNodeAlert } from "@/lib/node-alerts-store";
import { listNodes, flagFor, type NodeRow } from "@/lib/nodes-store";

function fmtGiB(bytes: number): string {
  const g = bytes / 1024 ** 3;
  return `${g.toFixed(g < 10 ? 2 : 1)} GiB`;
}

export function useNodeNicQuotaWatcher() {
  useEffect(() => {
    return subscribeFeed((snap: FeedSnapshot) => {
      const live = snap.beats;
      if (!live) return;

      const rows = listNodes();
      rows.forEach((r: NodeRow) => {
        if (r.isMaster) return;
        const limitBytes = Math.max(0, Number(r.trafficLimitGiB) || 0) * 1024 ** 3;
        if (!limitBytes) {
          clearNodeAlert(`node:${r.id}:nic-quota`);
          return;
        }
        
        const beat = live[r.id] as { vpsRxBytes?: number; vpsTxBytes?: number } | undefined;
        const rx = Number(beat?.vpsRxBytes ?? 0);
        const tx = Number(beat?.vpsTxBytes ?? 0);
        const total = rx + tx;
        if (!total) return;
        
        const pct = (total / limitBytes) * 100;

        if (pct >= 100) {
          raiseNodeAlert({
            id: `node:${r.id}:nic-quota`,
            nodeId: r.id,
            severity: "critical",
            label: `${flagFor(r.country)} ${r.id} · NIC quota exhausted — disabled`,
            detail: `Physical NIC traffic hit ${pct.toFixed(1)}% of the ${r.trafficLimitGiB} GiB plan cap (${fmtGiB(total)}). The panel backend auto-disabled the node and stopped its VPN planes to avoid overage. Raise the cap or reset the counter in the node's settings to re-enable.`,
          });
        } else if (pct >= 80) {
          raiseNodeAlert({
            id: `node:${r.id}:nic-quota`,
            nodeId: r.id,
            severity: "warning",
            label: `${flagFor(r.country)} ${r.id} · ${pct.toFixed(0)}% of NIC quota used`,
            detail: `Physical NIC traffic is at ${fmtGiB(total)} / ${r.trafficLimitGiB} GiB (${pct.toFixed(1)}%). The node auto-disables at 100% to avoid provider overage charges.`,
          });
        } else {
          clearNodeAlert(`node:${r.id}:nic-quota`);
        }
      });
    });
  }, []);
}
