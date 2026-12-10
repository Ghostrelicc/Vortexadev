import { useEffect } from "react";
import { subscribeFeed, type XrayUpdateInfo, type FeedSnapshot } from "@/lib/node-feed";
import { raiseNodeAlert, clearNodeAlert } from "@/lib/node-alerts-store";

function cmpVer(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

export function useXrayUpdateWatcher() {
  useEffect(() => {
    return subscribeFeed((snap: FeedSnapshot) => {
      const update = snap.xrayUpdate as XrayUpdateInfo | undefined;
      if (!update) return;

      const latest = (update.available?.length ? update.available[0] : update.current);
      if (!latest || typeof latest !== 'string') return;

      const nodes = update.nodes || {};
      const outdated = Object.entries(nodes).filter(
        ([_, ver]) => ver && cmpVer(latest, ver) > 0
      );

      if (outdated.length) {
        raiseNodeAlert({
          id: "xray:update",
          nodeId: "*",
          severity: "warning",
          label: `Xray update available: ${latest}`,
          detail: `${outdated.length} node(s) are behind: ${outdated
            .map(([id, ver]) => `${id} (${ver})`)
            .join(", ")}`,
        });
      } else {
        clearNodeAlert("xray:update");
      }
    });
  }, []);
}
