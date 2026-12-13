import type { NodeReality } from "./reality-link";
import type { NodeRow } from "./nodes-store";
import type { ConfigSecurity, ConfigTransport } from "./node-configs";
import { publicPortsFor } from "./transport-ports";
import { REAL_PATHS, XHTTP_MODE_PATHS } from "./client-paths";

export interface BuiltinConfig {
  proto: string;
  net: ConfigTransport;
  sec: ConfigSecurity;
  port: number;
}

/** Display the existing listener paths without adding any editable slot option. */
export function builtinSpiderPaths(proto: string, net: ConfigTransport): { mode?: string; path: string }[] {
  if (net === "xhttp") {
    return Object.entries(XHTTP_MODE_PATHS).flatMap(([mode, paths]) =>
      paths[proto] ? [{ mode, path: paths[proto] }] : [],
    );
  }
  const path = REAL_PATHS[net]?.[proto];
  return path ? [{ path }] : [];
}

const REALITY_BUILTINS = ["vless-reality-tcp", "vless-reality-xhttp"] as const;

export function nodeBuiltins(node: Pick<NodeRow, "protocols" | "xrayTransports">, facts?: NodeReality): BuiltinConfig[] {
  const protocols: string[] = node.protocols ?? [];
  if (!protocols.includes("xray") && !protocols.some((p) => ["vless", "vmess", "trojan"].includes(p))) return [];
  const saved = node.xrayTransports?.length ? node.xrayTransports : ["vless-ws", "vmess-ws", "trojan-ws"];
  const transports = [...saved, ...REALITY_BUILTINS.filter((t) => !saved.includes(t))];
  return transports.flatMap((value): BuiltinConfig[] => {
    const [proto, ...parts] = value.split("-");
    const net = parts.join("-");
    if (net === "reality-tcp" || net === "reality-xhttp") {
      const transport = net === "reality-tcp" ? "tcp" : "xhttp";
      const port = facts?.[transport]?.port ?? 443;
      if (facts?.tcpTlsPorts && !facts[transport]) return [];
      return [{ proto, net: transport, sec: "reality", port }];
    }
    const transport = net as ConfigTransport;
    let ports = publicPortsFor(proto, transport, "tls");
    if (transport === "tcp" && facts?.tcpTlsPorts) {
      ports = proto === "vmess"
        ? (facts.vmessTcpTlsPort ? [facts.vmessTcpTlsPort] : [])
        : facts.tcpTlsPorts;
    }
    const rows: BuiltinConfig[] = ports.map((port) => ({ proto, net: transport, sec: "tls", port }));
    if (proto !== "trojan" && transport !== "tcp" && transport !== "grpc") {
      rows.push(...publicPortsFor(proto, transport, "ntls").map((port): BuiltinConfig => ({ proto, net: transport, sec: "ntls", port })));
    }
    return rows;
  });
}