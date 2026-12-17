export type ConfigProtocol = "vless" | "vmess" | "trojan";
export type ConfigTransport = "ws" | "grpc" | "tcp" | "httpupgrade" | "xhttp";
export type ConfigSecurity = "tls" | "ntls" | "reality";
export type ConfigXhttpMode = "auto" | "packet-up" | "stream-up" | "stream-one";
export type FeatureToggle = "default" | "on" | "off";
export type ConfigSockoptMode = "default" | "custom" | "off";
export type ConfigAllocateStrategy = "default" | "always" | "random";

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
  xhttpMode?: ConfigXhttpMode;
  headerHost?: string;
  grpcMultiMode?: boolean;
  vlessEncryption?: string;
  vlessDecryption?: string;
  sniffingMode?: FeatureToggle;
  sniffingDestOverride?: string[];
  sniffingMetadataOnly?: FeatureToggle;
  sniffingRouteOnly?: FeatureToggle;
  sniffingDomainsExcluded?: string[];
  sniffingIpsExcluded?: string[];
  sockoptMode?: ConfigSockoptMode;
  sockoptTcpFastOpen?: FeatureToggle;
  sockoptTcpCongestion?: string;
  sockoptTcpKeepAliveIdle?: number | null;
  sockoptTcpKeepAliveInterval?: number | null;
  sockoptAcceptProxyProtocol?: FeatureToggle;
  sockoptTcpWindowClamp?: number | null;
  sockoptTcpUserTimeout?: number | null;
  allocateStrategy?: ConfigAllocateStrategy;
  allocateRefresh?: number | null;
  allocateConcurrency?: number | null;
  muxMode?: FeatureToggle;
  muxConcurrency?: number | null;
  xmuxMode?: FeatureToggle;
  xmuxMaxConcurrency?: string;
  xmuxMaxConnections?: string;
  xmuxCMaxReuseTimes?: string;
  xmuxHMaxRequestTimes?: string;
  xmuxHMaxReusableSecs?: string;
  xmuxHKeepAlivePeriod?: number | null;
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
export const XHTTP_MODES: ConfigXhttpMode[] = ["auto", "packet-up", "stream-up", "stream-one"];
export const XHTTP_MODE_LABEL: Record<ConfigXhttpMode, string> = {
  auto: "Auto",
  "packet-up": "Packet up",
  "stream-up": "Stream up",
  "stream-one": "Stream one",
};
export const CLOUDFLARE_REALITY = { dest: "www.cloudflare.com:443", serverNames: ["www.cloudflare.com"] };

export const FEATURE_TOGGLES: FeatureToggle[] = ["default", "on", "off"];
export const FEATURE_TOGGLE_LABEL: Record<FeatureToggle, string> = {
  default: "Default",
  on: "On",
  off: "Off",
};
export const SOCKOPT_MODES: ConfigSockoptMode[] = ["default", "custom", "off"];
export const SOCKOPT_MODE_LABEL: Record<ConfigSockoptMode, string> = {
  default: "Default (node fast sockopt)",
  custom: "Custom overrides",
  off: "Off (omit sockopt)",
};
export const ALLOCATE_STRATEGIES: ConfigAllocateStrategy[] = ["default", "always", "random"];
export const ALLOCATE_STRATEGY_LABEL: Record<ConfigAllocateStrategy, string> = {
  default: "Default",
  always: "Always",
  random: "Random",
};
export const SNIFF_PROTOCOLS = ["http", "tls", "quic", "fakedns"] as const;
export const DEFAULT_SNIFF_DEST = ["http", "tls", "quic"];
export const DEFAULT_CONGESTION = "bbr";
export const DEFAULT_MUX_CONCURRENCY = 8;
export const MUX_MAX_CONCURRENCY = 128;
export const XMUX_DEFAULTS = {
  maxConcurrency: "16-32",
  maxConnections: "0",
  cMaxReuseTimes: "0",
  hMaxRequestTimes: "600-900",
  hMaxReusableSecs: "1800-3000",
  hKeepAlivePeriod: 0,
} as const;
export const XMUX_RANGE_RE = /^(?:0|[1-9]\d{0,6})(?:-(?:0|[1-9]\d{0,6}))?$/;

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
const VLESS_SECRET_RE = /^[A-Za-z0-9._+/-]{1,2048}={0,2}$/;

export function cleanSecretToken(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s || s.toLowerCase() === "none") return "";
  return VLESS_SECRET_RE.test(s) ? s : "";
}

export function cleanHeaderHost(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return "";
  const idx = s.lastIndexOf(":");
  const host = idx > 0 ? s.slice(0, idx) : s;
  const port = idx > 0 ? s.slice(idx + 1) : "";
  if (!HOST_RE.test(host)) return "";
  if (port && (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)) return "";
  return s;
}

export function cleanFeatureToggle(v: unknown): FeatureToggle {
  return v === "on" || v === "off" ? v : "default";
}

export function cleanSockoptMode(v: unknown): ConfigSockoptMode {
  return v === "custom" || v === "off" ? v : "default";
}

export function cleanAllocateStrategy(v: unknown): ConfigAllocateStrategy {
  return v === "always" || v === "random" ? v : "default";
}

function cleanOptInt(v: unknown, lo: number, hi: number): number | null {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
}

function cleanSniffDest(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : [];
  const picked = [
    ...new Set(raw.map((x) => String(x).trim().toLowerCase()).filter((x) => (SNIFF_PROTOCOLS as readonly string[]).includes(x))),
  ];
  return picked.length ? picked : [...DEFAULT_SNIFF_DEST];
}

export function validDomainRule(v: string): boolean {
  const s = v.trim();
  if (!s || s.length > 512) return false;
  if (/^regexp:.+$/i.test(s)) return true;
  return /^[a-z0-9*_.-]{1,253}$/i.test(s);
}

export function validIpRule(v: string): boolean {
  const s = v.trim();
  const parts = s.split("/");
  if (parts.length > 2) return false;
  const [addr, prefix] = parts;
  if (!addr) return false;
  if (prefix !== undefined && !/^\d{1,3}$/.test(prefix)) return false;
  if (addr.includes(":")) {
    if (!/^[0-9a-f:.]+$/i.test(addr) || !addr.includes(":")) return false;
    return prefix === undefined || Number(prefix) <= 128;
  }
  const octets = addr.split(".");
  if (octets.length !== 4 || octets.some((o) => !/^\d{1,3}$/.test(o) || Number(o) > 255)) return false;
  return prefix === undefined || Number(prefix) <= 32;
}

function cleanDomainRules(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : [];
  return [...new Set(raw.map((x) => String(x).trim()).filter((x) => validDomainRule(x)))].slice(0, 64);
}

function cleanIpRules(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : [];
  return [...new Set(raw.map((x) => String(x).trim()).filter((x) => validIpRule(x)))].slice(0, 64);
}

function cleanCongestion(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[a-z0-9_]{1,24}$/.test(s) ? s : "";
}

function cleanXmuxRange(v: unknown, fallback: string): string {
  const s = String(v ?? "").trim();
  return XMUX_RANGE_RE.test(s) ? s : fallback;
}

export type ConfigErrors = Partial<
  Record<
    | "name"
    | "port"
    | "path"
    | "address"
    | "host"
    | "sni"
    | "transport"
    | "realityDest"
    | "realityServerNames"
    | "realityShortIds"
    | "headerHost"
    | "vlessEncryption"
    | "vlessDecryption"
    | "sniffingDestOverride"
    | "sniffingDomainsExcluded"
    | "sniffingIpsExcluded"
    | "sockoptTcpCongestion"
    | "sockoptTcpKeepAliveIdle"
    | "sockoptTcpKeepAliveInterval"
    | "sockoptTcpWindowClamp"
    | "sockoptTcpUserTimeout"
    | "muxConcurrency"
    | "xmuxMaxConcurrency"
    | "xmuxMaxConnections"
    | "xmuxCMaxReuseTimes"
    | "xmuxHMaxRequestTimes"
    | "xmuxHMaxReusableSecs"
    | "xmuxHKeepAlivePeriod"
    | "allocateRefresh"
    | "allocateConcurrency",
    string
  >
>;

type Sibling = Pick<NodeConfig, "id" | "name" | "port"> & Partial<Pick<NodeConfig, "security" | "path" | "enabled">>;

export function validateConfig(
  c: Pick<NodeConfig, "id" | "name" | "port" | "path" | "transport" | "address" | "host" | "sni"> & Partial<NodeConfig>,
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
    else     if (sids.some((s) => !SID_RE.test(s))) e.realityShortIds = "shortIds must be 8–16 hex characters";
  }
  const hh = (c.headerHost ?? "").trim().toLowerCase();
  if (hh && c.transport !== "tcp" && cleanHeaderHost(hh) !== hh)
    e.headerHost = "Host header must be a domain or IPv4 address, optionally with :port";
  if ((c.protocol ?? "vless") === "vless") {
    const enc = (c.vlessEncryption ?? "").trim();
    const dec = (c.vlessDecryption ?? "").trim();
    const encEmpty = !enc || enc.toLowerCase() === "none";
    const decEmpty = !dec || dec.toLowerCase() === "none";
    if (!encEmpty && !VLESS_SECRET_RE.test(enc))
      e.vlessEncryption = "Encryption must be one token from xray vlessenc (no spaces)";
    if (!decEmpty && !VLESS_SECRET_RE.test(dec))
      e.vlessDecryption = "Decryption must be one token from xray vlessenc (no spaces)";
    if (encEmpty !== decEmpty)
      e.vlessDecryption = "Set both the client encryption and server decryption values, or turn encryption off";
  }
  if ((c.sniffingMode ?? "default") !== "off") {
    const dest = c.sniffingDestOverride ?? DEFAULT_SNIFF_DEST;
    if (!dest.length) e.sniffingDestOverride = "Pick at least one protocol to sniff";
    else if (dest.some((x) => !(SNIFF_PROTOCOLS as readonly string[]).includes(x)))
      e.sniffingDestOverride = "Unsupported sniffing protocol";
    const domains = c.sniffingDomainsExcluded ?? [];
    if (domains.some((x) => !validDomainRule(String(x)))) e.sniffingDomainsExcluded = "Domain names or regexp: patterns only";
    const ips = c.sniffingIpsExcluded ?? [];
    if (ips.some((x) => !validIpRule(String(x)))) e.sniffingIpsExcluded = "IP addresses or CIDR prefixes only";
  }
  if ((c.sockoptMode ?? "default") === "custom") {
    const cc = (c.sockoptTcpCongestion ?? "").trim().toLowerCase();
    if (cc && !/^[a-z0-9_]{1,24}$/.test(cc)) e.sockoptTcpCongestion = "TCP congestion token only (bbr, cubic, reno)";
    const checkInt = (v: number | null | undefined, lo: number, hi: number, key: keyof ConfigErrors, msg: string) => {
      if (v === null || v === undefined) return;
      if (!Number.isInteger(v) || v < lo || v > hi) e[key] = msg;
    };
    checkInt(c.sockoptTcpKeepAliveIdle, -1, 86400, "sockoptTcpKeepAliveIdle", "Seconds, -1 to disable, max 86400");
    checkInt(c.sockoptTcpKeepAliveInterval, -1, 86400, "sockoptTcpKeepAliveInterval", "Seconds, -1 to disable, max 86400");
    checkInt(c.sockoptTcpWindowClamp, 0, 1048576, "sockoptTcpWindowClamp", "Window clamp 0–1048576");
    checkInt(c.sockoptTcpUserTimeout, 0, 3600000, "sockoptTcpUserTimeout", "Milliseconds 0–3600000");
  }
  if (c.transport !== "xhttp" && (c.muxMode ?? "default") === "on" && c.muxConcurrency != null) {
    if (!Number.isInteger(c.muxConcurrency) || c.muxConcurrency < 1 || c.muxConcurrency > MUX_MAX_CONCURRENCY)
      e.muxConcurrency = `Concurrency must be 1–${MUX_MAX_CONCURRENCY}`;
  }
  if (c.transport === "xhttp" && (c.xmuxMode ?? "default") === "on") {
    const checkRange = (v: string | undefined, fallback: string, key: keyof ConfigErrors, msg: string) => {
      if (!XMUX_RANGE_RE.test((v ?? fallback).trim())) e[key] = msg;
    };
    checkRange(c.xmuxMaxConcurrency, XMUX_DEFAULTS.maxConcurrency, "xmuxMaxConcurrency", "Number or range like 16-32");
    checkRange(c.xmuxMaxConnections, XMUX_DEFAULTS.maxConnections, "xmuxMaxConnections", "Number or range like 0 or 0-4");
    checkRange(c.xmuxCMaxReuseTimes, XMUX_DEFAULTS.cMaxReuseTimes, "xmuxCMaxReuseTimes", "Number or range like 0 or 4-8");
    checkRange(c.xmuxHMaxRequestTimes, XMUX_DEFAULTS.hMaxRequestTimes, "xmuxHMaxRequestTimes", "Number or range like 600-900");
    checkRange(c.xmuxHMaxReusableSecs, XMUX_DEFAULTS.hMaxReusableSecs, "xmuxHMaxReusableSecs", "Number or range like 1800-3000");
    if (
      c.xmuxHKeepAlivePeriod != null &&
      (!Number.isInteger(c.xmuxHKeepAlivePeriod) || c.xmuxHKeepAlivePeriod < -1 || c.xmuxHKeepAlivePeriod > 86400)
    )
      e.xmuxHKeepAlivePeriod = "Seconds, -1 to disable, max 86400";
  }
  if ((c.allocateStrategy ?? "default") !== "default") {
    const checkInt = (v: number | null | undefined, lo: number, hi: number, key: keyof ConfigErrors, msg: string) => {
      if (v === null || v === undefined) return;
      if (!Number.isInteger(v) || v < lo || v > hi) e[key] = msg;
    };
    checkInt(c.allocateRefresh, 1, 1440, "allocateRefresh", "Minutes 1–1440");
    checkInt(c.allocateConcurrency, 1, 1024, "allocateConcurrency", "Concurrency 1–1024");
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

function xmuxValue(v: string): number | string {
  return /^\d+$/.test(v) ? Number(v) : v;
}

export function buildXhttpExtra(
  c: Pick<
    NodeConfig,
    | "transport"
    | "xmuxMode"
    | "xmuxMaxConcurrency"
    | "xmuxMaxConnections"
    | "xmuxCMaxReuseTimes"
    | "xmuxHMaxRequestTimes"
    | "xmuxHMaxReusableSecs"
    | "xmuxHKeepAlivePeriod"
  >,
): { xmux: Record<string, number | string> } | null {
  if (c.transport !== "xhttp" || c.xmuxMode !== "on") return null;
  const maxConcurrency = cleanXmuxRange(c.xmuxMaxConcurrency, XMUX_DEFAULTS.maxConcurrency);
  const maxConnections = cleanXmuxRange(c.xmuxMaxConnections, XMUX_DEFAULTS.maxConnections);
  const cMaxReuseTimes = cleanXmuxRange(c.xmuxCMaxReuseTimes, XMUX_DEFAULTS.cMaxReuseTimes);
  const hMaxRequestTimes = cleanXmuxRange(c.xmuxHMaxRequestTimes, XMUX_DEFAULTS.hMaxRequestTimes);
  const hMaxReusableSecs = cleanXmuxRange(c.xmuxHMaxReusableSecs, XMUX_DEFAULTS.hMaxReusableSecs);
  const hKeepAlivePeriod = cleanOptInt(c.xmuxHKeepAlivePeriod, -1, 86400) ?? XMUX_DEFAULTS.hKeepAlivePeriod;
  return {
    xmux: {
      maxConcurrency: xmuxValue(maxConcurrency),
      maxConnections: xmuxValue(maxConnections),
      cMaxReuseTimes: xmuxValue(cMaxReuseTimes),
      hMaxRequestTimes: xmuxValue(hMaxRequestTimes),
      hMaxReusableSecs: xmuxValue(hMaxReusableSecs),
      hKeepAlivePeriod,
    },
  };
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
  const hh = net === "tcp" ? "" : cleanHeaderHost(c.headerHost);
  const xhttpMode = XHTTP_MODES.includes(c.xhttpMode as ConfigXhttpMode) ? (c.xhttpMode as ConfigXhttpMode) : "auto";
  const vlessEnc = c.protocol === "vless" ? cleanSecretToken(c.vlessEncryption) || "none" : "none";
  const xhttpExtra = buildXhttpExtra(c);
  if (c.security === "reality") {
    const names = c.realityServerNames ?? [];
    const q = new URLSearchParams();
    q.set("encryption", vlessEnc);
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
      if (hh) q.set("authority", hh);
    } else {
      q.set("path", c.path || "/");
      q.set("mode", xhttpMode);
      if (hh) q.set("host", hh);
      if (xhttpExtra) q.set("extra", JSON.stringify(xhttpExtra));
    }
    return `vless://${id}@${dial}:${c.port}?${q.toString()}#${encodeURIComponent(remark)}`;
  }
  const defaultAlpn = net === "grpc" ? "h2" : net === "ws" || net === "httpupgrade" ? "http/1.1" : "";
  const alpn = c.alpn || defaultAlpn;
  if (c.protocol === "vmess") {
    const cfg: Record<string, string> = {
      v: "2", ps: remark, add: dial, port: String(c.port), id, aid: "0", scy: "auto",
      net, type: net === "grpc" ? "gun" : "none", host: hh || host, tls: tls ? "tls" : "", sni: tls ? sni : "",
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
  if (c.protocol === "vless") q.set("encryption", vlessEnc);
  q.set("type", net);
  q.set("security", tls ? "tls" : "none");
  q.set("host", hh || host);
  if (tls) {
    q.set("sni", sni);
    if (alpn) q.set("alpn", alpn);
    q.set("fp", fp);
    if (c.allowInsecure) q.set("allowInsecure", "1");
  }
  if (net === "grpc") {
    q.set("serviceName", c.path);
    q.set("mode", "gun");
    q.set("authority", hh || host);
  } else if (net !== "tcp" && c.path) q.set("path", c.path);
  if (net === "xhttp") {
    q.set("mode", xhttpMode);
    if (xhttpExtra) q.set("extra", JSON.stringify(xhttpExtra));
  }
  if (c.protocol === "vless" && tls && net === "tcp" && c.flow) q.set("flow", c.flow);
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
  const enc = protocol === "vless" ? cleanSecretToken(r.vlessEncryption) : "";
  const dec = protocol === "vless" ? cleanSecretToken(r.vlessDecryption) : "";
  const muxMode = transport === "xhttp" ? "default" : cleanFeatureToggle(r.muxMode);
  const allocateStrategy = cleanAllocateStrategy(r.allocateStrategy);
  const xmuxOn = transport === "xhttp" && protocol !== "vmess" && r.xmuxMode === "on";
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
    flow:
      protocol === "vless" && transport === "tcp" && security !== "ntls" && r.flow === "xtls-rprx-vision"
        ? "xtls-rprx-vision"
        : "",
    xhttpMode: XHTTP_MODES.includes(r.xhttpMode as ConfigXhttpMode) ? (r.xhttpMode as ConfigXhttpMode) : "auto",
    headerHost: transport === "tcp" ? "" : cleanHeaderHost(r.headerHost),
    grpcMultiMode: r.grpcMultiMode !== false,
    vlessEncryption: enc && dec ? enc : "",
    vlessDecryption: enc && dec ? dec : "",
    sniffingMode: cleanFeatureToggle(r.sniffingMode),
    sniffingDestOverride: cleanSniffDest(r.sniffingDestOverride),
    sniffingMetadataOnly: cleanFeatureToggle(r.sniffingMetadataOnly),
    sniffingRouteOnly: cleanFeatureToggle(r.sniffingRouteOnly),
    sniffingDomainsExcluded: cleanDomainRules(r.sniffingDomainsExcluded),
    sniffingIpsExcluded: cleanIpRules(r.sniffingIpsExcluded),
    sockoptMode: cleanSockoptMode(r.sockoptMode),
    sockoptTcpFastOpen: cleanFeatureToggle(r.sockoptTcpFastOpen),
    sockoptTcpCongestion: cleanCongestion(r.sockoptTcpCongestion),
    sockoptTcpKeepAliveIdle: cleanOptInt(r.sockoptTcpKeepAliveIdle, -1, 86400),
    sockoptTcpKeepAliveInterval: cleanOptInt(r.sockoptTcpKeepAliveInterval, -1, 86400),
    sockoptAcceptProxyProtocol: cleanFeatureToggle(r.sockoptAcceptProxyProtocol),
    sockoptTcpWindowClamp: cleanOptInt(r.sockoptTcpWindowClamp, 0, 1048576),
    sockoptTcpUserTimeout: cleanOptInt(r.sockoptTcpUserTimeout, 0, 3600000),
    allocateStrategy,
    allocateRefresh: allocateStrategy === "default" ? null : cleanOptInt(r.allocateRefresh, 1, 1440),
    allocateConcurrency: allocateStrategy === "default" ? null : cleanOptInt(r.allocateConcurrency, 1, 1024),
    muxMode,
    muxConcurrency: muxMode === "on" ? cleanOptInt(r.muxConcurrency, 1, MUX_MAX_CONCURRENCY) : null,
    xmuxMode: xmuxOn ? "on" : "default",
    xmuxMaxConcurrency: xmuxOn ? cleanXmuxRange(r.xmuxMaxConcurrency, XMUX_DEFAULTS.maxConcurrency) : XMUX_DEFAULTS.maxConcurrency,
    xmuxMaxConnections: xmuxOn ? cleanXmuxRange(r.xmuxMaxConnections, XMUX_DEFAULTS.maxConnections) : XMUX_DEFAULTS.maxConnections,
    xmuxCMaxReuseTimes: xmuxOn ? cleanXmuxRange(r.xmuxCMaxReuseTimes, XMUX_DEFAULTS.cMaxReuseTimes) : XMUX_DEFAULTS.cMaxReuseTimes,
    xmuxHMaxRequestTimes: xmuxOn ? cleanXmuxRange(r.xmuxHMaxRequestTimes, XMUX_DEFAULTS.hMaxRequestTimes) : XMUX_DEFAULTS.hMaxRequestTimes,
    xmuxHMaxReusableSecs: xmuxOn ? cleanXmuxRange(r.xmuxHMaxReusableSecs, XMUX_DEFAULTS.hMaxReusableSecs) : XMUX_DEFAULTS.hMaxReusableSecs,
    xmuxHKeepAlivePeriod: xmuxOn
      ? cleanOptInt(r.xmuxHKeepAlivePeriod, -1, 86400) ?? XMUX_DEFAULTS.hKeepAlivePeriod
      : XMUX_DEFAULTS.hKeepAlivePeriod,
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
