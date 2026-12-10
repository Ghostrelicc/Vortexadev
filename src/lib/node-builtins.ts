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

export function nodeBuiltins(node: Pick<NodeRow, "protocols" | "xrayTransports">): BuiltinConfig[] {
  const protocols: string[] = node.protocols ?? [];
  if (!protocols.includes("xray") && !protocols.some((p) => ["vless", "vmess", "trojan"].includes(p))) return [];
  const saved = node.xrayTransports?.length ? node.xrayTransports : ["vless-ws", "vmess-ws", "trojan-ws"];
  // Every Xray node runs the VLESS REALITY listeners on 443 (TCP + xHTTP),
  // whether or not its saved list names them — older server editors never
  // offered REALITY, so such nodes would otherwise hide a real listener.
  const transports = [...saved, ...REALITY_BUILTINS.filter((t) => !saved.includes(t))];
  return transports.flatMap((value): BuiltinConfig[] => {
    const [proto, ...parts] = value.split("-");
    const net = parts.join("-");
    if (net.startsWith("reality-")) return [{ proto, net: net.slice(8) as ConfigTransport, sec: "reality", port: 443 }];
    const transport = net as ConfigTransport;
    const rows: BuiltinConfig[] = publicPortsFor(proto, transport, "tls").map((port) => ({ proto, net: transport, sec: "tls", port }));
    if (proto !== "trojan" && transport !== "tcp" && transport !== "grpc") {
      rows.push(...publicPortsFor(proto, transport, "ntls").map((port): BuiltinConfig => ({ proto, net: transport, sec: "ntls", port })));
    }
    return rows;
  });
}