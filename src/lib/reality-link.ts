// VLESS REALITY share links. Must match backend/agent/main.py `_reality_uri`.
//
// On the wire REALITY is `type=tcp` or `type=xhttp` with `security=reality`;
// the stored transport names `reality-tcp` / `reality-xhttp` never appear in a
// link. REALITY xHTTP is always `mode=stream-one`. A node that has not
// reported its public keys gets NO REALITY link.

import { realityTcpSpiderPath } from "@/lib/node-configs";
import { XHTTP_MODE_PATHS } from "@/lib/client-paths";
import { isPrivateAddress } from "@/lib/transport-ports";
import { isRealityKey, isFullRealityShortId } from "@/lib/reality-validation";

export type RealityHop = {
  publicKey: string;
  port?: number;
  shortId: string;
  serverName: string;
  fingerprint?: string;
  spiderX?: string;
};
export type NodeReality = {
  tcp?: RealityHop;
  xhttp?: RealityHop;
  tcpTlsPorts?: number[];
  vmessTcpTlsPort?: number;
  directAddress?: string;
};

function validPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535;
}


export function cleanHop(h: unknown): RealityHop | undefined {
  if (!h || typeof h !== "object") return undefined;
  const o = h as Record<string, unknown>;
  const publicKey = String(o.publicKey ?? "").trim();
  const shortId = String(o.shortId ?? "").trim();
  const serverName = String(o.serverName ?? "").trim().toLowerCase();
  if (!isRealityKey(publicKey) || !isFullRealityShortId(shortId) || !/^[a-z0-9.-]+$/.test(serverName))
    return undefined;
  const spx = String(o.spiderX ?? "").trim();
  return { publicKey, shortId, serverName, ...(validPort(o.port) ? { port: o.port } : {}), fingerprint: String(o.fingerprint ?? "chrome") || "chrome", ...(spx.startsWith("/") ? { spiderX: spx } : {}) };
}

export function cleanNodeReality(value: unknown): NodeReality | undefined {
  const r = value as Record<string, unknown> | undefined;
  const tcp = cleanHop(r?.tcp);
  const xhttp = cleanHop(r?.xhttp);
  const tcpTlsPorts = Array.isArray(r?.tcpTlsPorts) ? r.tcpTlsPorts.filter(validPort).slice(0, 16) : undefined;
  const address = String(r?.directAddress ?? "");
  const directAddress = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) &&
    address.split(".").every((part) => Number(part) <= 255) && !isPrivateAddress(address) ? address : undefined;
  if (tcp || xhttp || tcpTlsPorts || directAddress) return {
    tcp,
    xhttp,
    tcpTlsPorts,
    directAddress,
    vmessTcpTlsPort: validPort(r?.vmessTcpTlsPort) ? r.vmessTcpTlsPort : undefined,
  };
}

let cache: Record<string, NodeReality> = {};

export function setRealityParams(map: unknown): void {
  const next: Record<string, NodeReality> = {};
  if (map && typeof map === "object") {
    for (const [id, v] of Object.entries(map as Record<string, unknown>)) {
      const facts = cleanNodeReality(v);
      if (facts) next[id] = facts;
    }
  }
  cache = next;
}

/** Compatibility hook: never invent a node key from fleet settings. */
export function setFleetReality(_pub: unknown): void {}

export function realityForNode(ids: Array<string | undefined>, _nodeHost?: string): NodeReality | undefined {
  let tcp: RealityHop | undefined;
  let xhttp: RealityHop | undefined;
  let front: NodeReality | undefined;
  for (const id of ids) {
    if (!id) continue;
    tcp ??= cache[id]?.tcp;
    xhttp ??= cache[id]?.xhttp;
    if (!front && (cache[id]?.tcpTlsPorts || cache[id]?.directAddress)) front = cache[id];
    if (tcp && xhttp && front) break;
  }
  return tcp || xhttp || front ? { ...front, tcp, xhttp } : undefined;
}

export function realityLink(args: {
  uuid: string;
  host: string;
  hostHeader?: string;
  net: "reality-tcp" | "reality-xhttp";
  hop: RealityHop;
  flow?: string;
  remark: string;
}): string {
  const { uuid, host, hostHeader, net, hop, flow, remark } = args;
  // Built by hand (not URLSearchParams) so the order and encoding are identical
  // to the Python generator.
  const e = encodeURIComponent;
  const spiderPath = net === "reality-tcp" ? realityTcpSpiderPath(hop.spiderX) : hop.spiderX;
  let q =
    `encryption=none&type=${net === "reality-xhttp" ? "xhttp" : "tcp"}` +
    `&security=reality&sni=${e(hop.serverName)}&fp=${e(hop.fingerprint || "chrome")}` +
    `&pbk=${e(hop.publicKey)}&sid=${e(hop.shortId)}` +
    (spiderPath ? `&spx=${e(spiderPath)}` : "");
  if (net === "reality-tcp") {
    q += `&flow=${e(flow === "xtls-rprx-vision-udp443" ? flow : "xtls-rprx-vision")}&headerType=none`;
  } else {
    q += `&path=${e(XHTTP_MODE_PATHS["stream-one"].vless)}&mode=stream-one&host=${e(hostHeader || hop.serverName)}`;
  }
  return `vless://${uuid}@${host}:${hop.port ?? 443}?${q}#${e(remark)}`;
}
