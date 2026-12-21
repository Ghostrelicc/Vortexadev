import type { Cdn } from "@/lib/api";
import type { NodeRow } from "@/lib/nodes-store";

export const CDN_XRAY_PROTOCOLS = ["vless", "vmess", "trojan"] as const;

export function newAccountCdn(cdn: Cdn) {
  return Boolean(cdn.enabled !== false && cdn.url?.trim() && !cdn.accountIds?.length &&
    (!cdn.protocols?.length || cdn.protocols.includes("xray")) &&
    (!cdn.transports?.length || cdn.transports.some(t => t === "ws" || t === "xhttp")));
}

function serves(cdn: Cdn, node: NodeRow) {
  return !cdn.nodeIds?.length || cdn.nodeIds.some(ref =>
    [node.id, node.uuid].some(value => value?.toLowerCase() === ref.toLowerCase()));
}

export function cdnDelivery(cdns: Cdn[], ids: string[], nodes: NodeRow[], requested: string[]) {
  const endpoints = cdns.filter(c => ids.includes(c.id) && newAccountCdn(c));
  const candidates = nodes.filter(n => n.status !== "disabled" && n.protocols.includes("xray") && endpoints.some(c => serves(c, n)));
  const selected = candidates.length === 1 ? candidates : candidates.filter(n => requested.includes(n.uuid) || requested.includes(n.id));
  const protocol = endpoints.length > 0 && endpoints.length === new Set(ids).size && selected.length > 0
    ? CDN_XRAY_PROTOCOLS.find(p => endpoints.every(c =>
      (!c.xrayProtocols?.length || c.xrayProtocols.includes(p)) && selected.some(n => serves(c, n))))
    : undefined;
  const transports = (["ws", "xhttp"] as const).filter(t => endpoints.some(c => !c.transports?.length || c.transports.includes(t)));
  return { candidates, selected, protocol, transports };
}
