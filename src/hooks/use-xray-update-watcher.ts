import { useEffect } from "react";
import { subscribeFeed, protocolUpdateLabels, type UpgradableProtocol, type XrayUpdateInfo, type FeedSnapshot } from "@/lib/node-feed";
import { raiseNodeAlert, clearNodeAlert } from "@/lib/node-alerts-store";
import { compareXrayVersions, normalizeXrayVersion } from "@/lib/xray-version";

export function useXrayUpdateWatcher() {
  useEffect(() => {
    return subscribeFeed((snap: FeedSnapshot) => {
      const update = snap.xrayUpdate as XrayUpdateInfo | undefined;
      if (!update) return;

      for (const [key, label] of Object.entries(protocolUpdateLabels)) {
        const protocol = key as UpgradableProtocol;
        const available = Object.entries(update.protocols ?? {}).flatMap(([node, checks]) =>
          checks[protocol]?.available ? [`${node} → ${checks[protocol]?.latest}`] : []);
        if (available.length && update.alertsEnabled !== false) {
          raiseNodeAlert({
            id: `protocol:update:${protocol}`, nodeId: "*", severity: "warning",
            label: `${label} update available`, detail: available.join(", "),
          });
        } else clearNodeAlert(`protocol:update:${protocol}`);
      }
      const latest = normalizeXrayVersion(update.available?.length ? update.available[0] : update.current);
      if (!latest || typeof latest !== 'string') return;

      const nodes = update.nodes || {};
      const outdated = Object.entries(nodes).filter(
        ([_, ver]) => normalizeXrayVersion(ver) && compareXrayVersions(latest, ver) > 0
      );

      if (outdated.length && update.alertsEnabled !== false) {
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
