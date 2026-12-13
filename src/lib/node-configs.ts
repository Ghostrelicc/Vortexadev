export type ConfigProtocol = "vless" | "vmess" | "trojan";
export type ConfigTransport = "ws" | "grpc" | "tcp" | "httpupgrade" | "xhttp";
export type ConfigSecurity = "tls" | "ntls" | "reality";

export interface NodeConfig {
  id: string;
  nodeId: string;
  name: string;
  protocol: ConfigProtocol;
  transport: ConfigTransport;
  security: ConfigSecurity;
  address: string;
  host: string;
  sni: string;
  port: number;
  path: string;
  allowInsecure: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  alpn?: string;
  fingerprint?: string;
  flow?: string;
  realityDest?: string;
  realityServerNames?: string[];
  realityShortIds?: string[];
  realitySpiderX?: string;
  realityDefaultDest?: string;
  realityDefaultServerNames?: string[];
  groupId?: string;
}

export const CONFIG_PROTOCOLS: ConfigProtocol[] = ["vless", "vmess", "trojan"];
export const CONFIG_TRANSPORTS: ConfigTransport[] = ["ws", "grpc", "tcp", "httpupgrade", "xhttp"];
export const REALITY_TRANSPORTS: ConfigTransport[] = ["tcp", "xhttp", "grpc"];
export const SHARED_TRANSPORTS: ConfigTransport[] = ["ws", "httpupgrade", "xhttp"];
export const FINGERPRINTS = ["chrome", "firefox", "safari", "ios", "android", "edge", "random", "randomized"];
export const ALPN_OPTIONS = ["", "h2", "http/1.1", "h2,http/1.1"];
export const CLOUDFLARE_REALITY = { dest: "www.cloudflare.com:443", serverNames: ["www.cloudflare.com"] };

export const TRANSPORT_LABEL: Record<ConfigTransport, string> = {
  ws: "WS",
  grpc: "gRPC",
  tcp: "TCP",
  httpupgrade: "HTTPUpgrade",
  xhttp: "xHTTP",
};

export const SECURITY_LABEL: Record<ConfigSecurity, string> = { tls: "TLS", ntls: "NTLS", reality: "REALITY" };

export const CF_TLS_PORTS = [443, 2053, 2083, 2087, 2096, 8443] as const;
export const CF_HTTP_PORTS = [80, 8080, 8880, 2052, 2082, 2086, 2095] as const;

export const FRONT_TLS_PORTS: ReadonlySet<number> = new Set([443, 2053, 2083, 2096, 8443]);
export const FRONT_PLAIN_PORTS: ReadonlySet<number> = new Set([8080, 8880, 2052, 2082, 2095]);

export const PORT_OWNERS: ReadonlyMap<number, string> = new Map<number, string>([
  [22, "SSH"],
  [53, "DNS"],
  [80, "nginx (HTTP, certificate renewal)"],
  [443, "the built-in TLS front"],
  [5667, "ZIVPN"],
  [8081, "nginx fallback"],
  [8082, "nginx gRPC fallback"],
  [10085, "the Xray stats API"],
  [18443, "the REALITY loopback front"],
  [18445, "the REALITY xHTTP loopback"],
  [18446, "the dedicated Trojan loopback"],
  [2086, "built-in VMess TCP (plain)"],
  [2087, "built-in VMess TCP (TLS)"],
  [2443, "direct Xray TLS"],
  [2444, "direct VMess TLS"],
  [2445, "direct Xray TLS fallback"],
  [2446, "direct VMess TLS fallback"],
  [2447, "dedicated TCP TLS"],
  [2448, "dedicated TCP TLS fallback"],
  [2449, "dedicated TCP REALITY"],
  [2450, "dedicated TCP REALITY fallback"],
  ...[2053, 2083, 2096, 8443].map((p) => [p, "the built-in TLS front"] as [number, string]),
  ...[8080, 8880, 2052, 2082, 2095].map((p) => [p, "the built-in plain front"] as [number, string]),
  ...[10000, 10010, 10020, 10030, 10040, 10050, 10060, 10070, 10080, 10090].flatMap((b) =>
    [1, 2, 3].map((i) => [b + i, "a built-in Xray inbound"] as [number, string]),
  ),
]);

export const RESERVED_PORTS: ReadonlySet<number> = new Set(PORT_OWNERS.keys());

export const BUILTIN_PATHS: ReadonlySet<string> = new Set([
  "/assets", "/stream", "/media", "/upload", "/download", "/content", "/video", "/playback", "/manifest",
  "/telemetry", "/metrics", "/collect", "/edge", "/gateway", "/relay", "/live", "/events", "/channel",
  "/vless", "/vmess", "/trojan",
]);

export function portOptions(security: ConfigSecurity): number[] {
  if (security === "tls") return [...CF_TLS_PORTS];
  if (security === "ntls") return [...CF_HTTP_PORTS];
  return [];
}

export function sharesFront(c: Pick<NodeConfig, "security" | "port">): boolean {
  if (c.security === "tls") return FRONT_TLS_PORTS.has(c.port);
  if (c.security === "ntls") return FRONT_PLAIN_PORTS.has(c.port);
  return false;
}

export function newConfigId(): string {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return "c" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function newShortId(bytes = 8): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export const REALITY_TCP_SPIDER_PATH = "/spider";

export function realityTcpSpiderPath(value?: string): string {
  return value && /^\/[0-9a-f]{16}$/.test(value) ? value : REALITY_TCP_SPIDER_PATH;
}

export function generatedConfigPath(transport: ConfigTransport): string {
  if (transport === "tcp") return "";
  const segment = newConfigId();
  return transport === "grpc" ? segment : `/${segment}`;
}

export function matchesConfigTransport(
  config: Pick<NodeConfig, "protocol" | "transport" | "security">,
  transports?: readonly string[] | string,
): boolean {
  const name = config.security === "reality" && config.transport !== "grpc" ? `reality-${config.transport}` : config.transport;
  const selected = typeof transports === "string" ? transports.split(",") : transports;
  return selected?.some((transport) =>
    transport.trim().toLowerCase().replace(/^(vless|vmess|trojan)-/, "") === name,
  ) ?? false;
}

export function configLabel(c: Pick<NodeConfig, "protocol" | "transport" | "security" | "name">): string {
  return `${c.protocol.toUpperCase()} - ${TRANSPORT_LABEL[c.transport]} - ${SECURITY_LABEL[c.security]} - ${c.name}`;
}

export function effectiveSni(c: Pick<NodeConfig, "sni" | "host">, rootDomain: string): string {
  return (c.sni || c.host || rootDomain || "").trim();
}

export function effectiveHost(c: Pick<NodeConfig, "host" | "address">, rootDomain: string): string {
  return (c.host || c.address || rootDomain || "").trim();
}

const NAME_RE = /^[\p{L}\p{N} ._\-()]+$/u;
const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$|^\d{1,3}(?:\.\d{1,3}){3}$/i;
const DEST_RE = /^([a-z0-9.-]{1,253}):(\d{1,5})$/;
const SID_RE = /^(?:[0-9a-f]{2}){4,8}$/;

export type ConfigErrors = Partial<
  Record<"name" | "port" | "path" | "address" | "host" | "sni" | "transport" | "realityDest" | "realityServerNames" | "realityShortIds", string>
>;

type Sibling = Pick<NodeConfig, "id" | "name" | "port"> & Partial<Pick<NodeConfig, "security" | "path" | "enabled">>;

export function validateConfig(
  c: Pick<NodeConfig, "id" | "name" | "port" | "path" | "transport" | "address" | "host" | "sni"> &
    Partial<Pick<NodeConfig, "security" | "protocol" | "realityDest" | "realityServerNames" | "realityShortIds">>,
  siblings: readonly Sibling[],
): ConfigErrors {
  const e: ConfigErrors = {};
  const security = c.security ?? "tls";
  const name = c.name.trim();
  if (!name) e.name = "Name is required";
  else if (name.length > 64) e.name = "Name must be 64 characters or fewer";
  else if (!NAME_RE.test(name)) e.name = "Use letters, numbers, spaces, dots, dashes or brackets";
  else if (siblings.some((s) => s.id !== c.id && s.name.trim().toLowerCase() === name.toLowerCase()))
    e.name = `A config named "${name}" already exists on this node`;
  const path = c.path.trim();
  const shared = sharesFront({ security, port: c.port });
  if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) e.port = "Port must be 1–65535";
  else if (shared) {
    if (!SHARED_TRANSPORTS.includes(c.transport))
      e.port = `Port ${c.port} is used by ${PORT_OWNERS.get(c.port)}; only WS, HTTPUpgrade or xHTTP configs can share it by path`;
    else if (BUILTIN_PATHS.has(path)) e.path = `Path ${path} is used by ${PORT_OWNERS.get(c.port)} on port ${c.port}`;
    else {
      const clash = siblings.find(
        (s) => s.id !== c.id && s.port === c.port && (s.security ?? "tls") === security && (s.path ?? "").trim() === path,
      );
      if (clash) e.path = `Port ${c.port} path ${path} is already routed to "${clash.name}"`;
    }
  } else if (RESERVED_PORTS.has(c.port)) e.port = `Port ${c.port} is used by ${PORT_OWNERS.get(c.port)} on this node`;
  else {
    const clash = siblings.find((s) => s.id !== c.id && s.port === c.port);
    if (clash) e.port = `Port ${c.port} is already used by "${clash.name}"`;
  }
  if (!e.path) {
    if (c.transport === "grpc") {
      if (!path || path.includes("/") || /\s/.test(path)) e.path = "gRPC service name: no slashes or spaces";
    } else if (c.transport !== "tcp") {
      if (!path.startsWith("/") || /\s/.test(path)) e.path = "Path must start with /";
    }
  }
  for (const k of ["address", "host", "sni"] as const) {
    const v = c[k].trim();
    if (v && !HOST_RE.test(v)) e[k] = "Enter a valid domain or IPv4 address";
  }
  if (security === "reality") {
    if ((c.protocol ?? "vless") !== "vless" || !REALITY_TRANSPORTS.includes(c.transport))
      e.transport = "REALITY needs VLESS over TCP, xHTTP or gRPC";
    const m = DEST_RE.exec((c.realityDest ?? "").trim().toLowerCase());
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) e.realityDest = "Dest must be host:port, for example www.cloudflare.com:443";
    const names = c.realityServerNames ?? [];
    if (!names.length) e.realityServerNames = "Add at least one serverName";
    else if (names.some((n) => !/^[a-z0-9.-]{1,253}$/.test(n))) e.realityServerNames = "serverNames must be domain names";
    if (c.sni.trim() && !names.includes(c.sni.trim().toLowerCase()))
      e.sni = "Client SNI must match one of the REALITY server names";
    const sids = c.realityShortIds ?? [];
    if (!sids.length) e.realityShortIds = "Add at least one shortId";
    else if (sids.some((s) => !SID_RE.test(s))) e.realityShortIds = "shortIds must be 8–16 hex characters";
  }
  return e;
}

export interface LinkAccount {
  protocol: string;
  username: string;
  uuid?: string;
  password?: string;
}

function b64(s: string): string {
  if (typeof btoa === "function") return btoa(unescape(encodeURIComponent(s)));
  return Buffer.from(s, "utf8").toString("base64");
}

export function buildConfigLink(
  c: NodeConfig,
  a: LinkAccount,
  rootDomain: string,
  remark: string,
  realityPublicKey = "",
): string {
  const tls = c.security === "tls";
  const host = effectiveHost(c, rootDomain);
  const dial = (c.address || host).trim();
  const sni = effectiveSni(c, rootDomain);
  const net = c.transport;
  const fp = c.fingerprint || "chrome";
  const id = c.protocol === "trojan" ? (a.password || a.uuid || "") : (a.uuid || "");
  if (c.security === "reality") {
    const names = c.realityServerNames ?? [];
    const q = new URLSearchParams();
    q.set("encryption", "none");
    q.set("type", net);
    q.set("security", "reality");
    q.set("sni", names.includes(c.sni) ? c.sni : names[0] || "");
    q.set("fp", fp);
    q.set("pbk", realityPublicKey);
    q.set("sid", (c.realityShortIds ?? [])[0] || "");
    if (net === "tcp") {
      q.set("headerType", "none");
      q.set("spx", realityTcpSpiderPath(c.realitySpiderX));
      if (c.flow) q.set("flow", c.flow);
    } else if (net === "grpc") {
      q.set("serviceName", c.path);
      q.set("mode", "gun");
    } else {
      q.set("path", c.path || "/");
      q.set("mode", "auto");
    }
    return `vless://${id}@${dial}:${c.port}?${q.toString()}#${encodeURIComponent(remark)}`;
  }
  const defaultAlpn = net === "grpc" ? "h2" : net === "ws" || net === "httpupgrade" ? "http/1.1" : "";
  const alpn = c.alpn || defaultAlpn;
  if (c.protocol === "vmess") {
    const cfg: Record<string, string> = {
      v: "2", ps: remark, add: dial, port: String(c.port), id, aid: "0", scy: "auto",
      net, type: net === "grpc" ? "gun" : "none", host, tls: tls ? "tls" : "", sni: tls ? sni : "",
    };
    if (net !== "tcp" && c.path) cfg.path = c.path;
    if (tls) {
      cfg.fp = fp;
      if (alpn) cfg.alpn = alpn;
      if (c.allowInsecure) cfg.allowInsecure = "1";
    }
    return "vmess://" + b64(JSON.stringify(cfg));
  }
  const q = new URLSearchParams();
  if (c.protocol === "vless") q.set("encryption", "none");
  q.set("type", net);
  q.set("security", tls ? "tls" : "none");
  q.set("host", host);
  if (tls) {
    q.set("sni", sni);
    if (alpn) q.set("alpn", alpn);
    q.set("fp", fp);
    if (c.allowInsecure) q.set("allowInsecure", "1");
  }
  if (net === "grpc") {
    q.set("serviceName", c.path);
    q.set("mode", "gun");
    q.set("authority", host);
  } else if (net !== "tcp" && c.path) q.set("path", c.path);
  if (net === "xhttp") q.set("mode", "auto");
  return `${c.protocol}://${id}@${dial}:${c.port}?${q.toString()}#${encodeURIComponent(remark)}`;
}

const strList = (v: unknown, re: RegExp) =>
  Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim().toLowerCase()).filter((x) => re.test(x)))].slice(0, 16) : [];

export function normalizeConfig(nodeId: string, r: Partial<NodeConfig>): NodeConfig | null {
  const protocol = String(r.protocol || "").toLowerCase() as ConfigProtocol;
  const transport = String(r.transport || "").toLowerCase() as ConfigTransport;
  if (!CONFIG_PROTOCOLS.includes(protocol) || !CONFIG_TRANSPORTS.includes(transport)) return null;
  const id = String(r.id || "");
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return null;
  const security: ConfigSecurity = r.security === "ntls" ? "ntls" : r.security === "reality" ? "reality" : "tls";
  const out: NodeConfig = {
    id,
    nodeId,
    name: String(r.name || "").trim(),
    protocol,
    transport,
    security,
    address: String(r.address || "").trim().toLowerCase(),
    host: String(r.host || "").trim().toLowerCase(),
    sni: String(r.sni || "").trim().toLowerCase(),
    port: Number(r.port) || 0,
    path: transport === "tcp" ? "" : String(r.path ?? ""),
    allowInsecure: !!r.allowInsecure,
    enabled: r.enabled !== false,
    createdAt: Number(r.createdAt) || Date.now(),
    updatedAt: Number(r.updatedAt) || Date.now(),
    alpn: ALPN_OPTIONS.includes(String(r.alpn ?? "")) ? String(r.alpn ?? "") : "",
    fingerprint: FINGERPRINTS.includes(String(r.fingerprint ?? "")) ? String(r.fingerprint) : "chrome",
    flow: r.flow === "xtls-rprx-vision" ? "xtls-rprx-vision" : "",
  };
  if (r.groupId && /^[A-Za-z0-9_-]{4,64}$/.test(String(r.groupId))) out.groupId = String(r.groupId);
  if (security === "reality") {
    out.realityDest = String(r.realityDest ?? "").trim().toLowerCase();
    out.realityServerNames = strList(r.realityServerNames, /^[a-z0-9.-]{1,253}$/);
    out.realityShortIds = strList(r.realityShortIds, SID_RE);
    if (r.realitySpiderX && realityTcpSpiderPath(r.realitySpiderX) === r.realitySpiderX) {
      out.realitySpiderX = r.realitySpiderX;
    }
    out.realityDefaultDest = String(r.realityDefaultDest ?? "").trim().toLowerCase();
    out.realityDefaultServerNames = strList(r.realityDefaultServerNames, /^[a-z0-9.-]{1,253}$/);
  }
  return out;
}
