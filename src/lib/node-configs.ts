import { mergeTransportOverrides, transportObjects, transportOverridePaths, transportSchema, type ManagedFallback, type TransportObjects } from "./xray-transport-options";
import { cleanCustomSockopt, cleanTrafficShape, cleanTestseed, GLOBAL_CURVE_OPTIONS, type CustomSockoptEntry, type TrafficShape } from "./global-xray-settings";

export type ConfigProtocol = "vless" | "vmess" | "trojan";
export type ConfigTransport = "ws" | "grpc" | "tcp" | "httpupgrade" | "xhttp";
export type ConfigSecurity = "tls" | "ntls" | "reality";
export type ConfigXhttpMode = "auto" | "packet-up" | "stream-up" | "stream-one";
export type FeatureToggle = "default" | "on" | "off";
export type ConfigSockoptMode = "default" | "custom" | "off";
export type ConfigAllocateStrategy = "default" | "always" | "random";
export const GLOBAL_CONFIG_SCOPE = "@global";

export interface NodeConfig {
  id: string;
  nodeId: string;
  name: string;
  protocol: ConfigProtocol;
  advancedTransport?: TransportObjects;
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
  sockoptTcpNoDelay?: FeatureToggle;
  sockoptTcpMptcp?: FeatureToggle;
  sockoptTcpCongestion?: string;
  sockoptTcpKeepAliveIdle?: number | null;
  sockoptTcpKeepAliveInterval?: number | null;
  sockoptAcceptProxyProtocol?: FeatureToggle;
  sockoptTcpWindowClamp?: number | null;
  sockoptTcpUserTimeout?: number | null;
  sockoptTcpMaxSeg?: number | null;
  sockoptMark?: number | null;
  sockoptTproxy?: "off" | "redirect" | "tproxy";
  sockoptPenetrate?: FeatureToggle;
  sockoptV6Only?: FeatureToggle;
  sockoptInterface?: string;
  sockoptDialerProxy?: string;
  sockoptDomainStrategy?: string;
  sockoptTrustedXForwardedFor?: string[];
  sockoptCustom?: CustomSockoptEntry[];
  allocateStrategy?: ConfigAllocateStrategy;
  allocateRefresh?: number | null;
  allocateConcurrency?: number | null;
  muxMode?: FeatureToggle;
  muxConcurrency?: number | null;
  xudpConcurrency?: number | null;
  xudpUdp443?: "reject" | "allow" | "skip";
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
  fleetGlobal?: boolean;
  targetNodeIds?: string[];
  localOverrides?: (keyof NodeConfig)[];
  localTransportOverrides?: string[];
  directFrontend?: boolean;
  echMode?: "default" | "off" | "edge" | "node";
  echConfigList?: string;
  echServerKey?: string;
  realityMldsaSeed?: string;
  realityMldsaVerify?: string;
  tlsMinVersion?: "default" | "1.2" | "1.3";
  tlsMaxVersion?: "default" | "1.2" | "1.3";
  tlsCipherSuites?: string;
  tlsMasterKeyLog?: string;
  tlsCurvePreferences?: string[];
  tlsDisableSystemRoot?: FeatureToggle;
  tlsRejectUnknownSni?: FeatureToggle;
  wsEarlyData?: number | null;
  wsHeartbeatPeriod?: number | null;
  tlsSessionResumption?: FeatureToggle;
  tlsCertificatePin?: string;
  realityMasterKeyLog?: string;
  realityLimitFallbackUpload?: TrafficShape | null;
  realityLimitFallbackDownload?: TrafficShape | null;
  vlessDisableFlow?: boolean;
  vlessTestseed?: number[];
  realityMinClientVersion?: string;
  realityMaxClientVersion?: string;
  grpcClientMulti?: FeatureToggle;
  vmessCipher?: "auto" | "aes-128-gcm" | "chacha20-poly1305";
  realityMaxTimeDiff?: number | null;
  publishInSubscription?: boolean;
  xhttpBufferedPosts?: number | null;
  xhttpHeaderBytes?: number | null;
  xhttpSseHeader?: FeatureToggle;
}

export const PROFILE_SECRET_STORED = "__stored__";
export const PROFILE_SECRET_FIELDS = ["vlessDecryption", "echServerKey", "realityMldsaSeed"] as const;

export function redactProfileSecrets(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([id, rows]) => [
    id,
    Array.isArray(rows) ? rows.map((row) => {
      if (!row || typeof row !== "object") return row;
      return { ...row, ...Object.fromEntries(PROFILE_SECRET_FIELDS.filter((key) => row[key]).map((key) => [key, PROFILE_SECRET_STORED])) };
    }) : rows,
  ]));
}

const CONFIG_METADATA = new Set<keyof NodeConfig>(["id", "nodeId", "groupId", "createdAt", "updatedAt", "fleetGlobal", "targetNodeIds", "localOverrides", "localTransportOverrides"]);

export function changedConfigFields(before: NodeConfig, after: NodeConfig): (keyof NodeConfig)[] {
  const changed = new Set((Object.keys(after) as (keyof NodeConfig)[]).filter((field) =>
    !CONFIG_METADATA.has(field) && JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  ));
  for (const [publicField, secretField] of [
    ["vlessEncryption", "vlessDecryption"],
    ["echConfigList", "echServerKey"],
    ["realityMldsaVerify", "realityMldsaSeed"],
  ] as const) {
    if (changed.has(publicField) || changed.has(secretField)) {
      changed.add(publicField);
      changed.add(secretField);
    }
  }
  return [...changed];
}

export function mergeGlobalProfile(nodeId: string, template: NodeConfig, local?: NodeConfig): NodeConfig {
  const overrides = local?.localOverrides ?? [];
  const patch = Object.fromEntries(overrides.map((field) => [field, local?.[field]]));
  const localTransportOverrides = local?.localTransportOverrides;
  const merged = { ...template, ...patch, nodeId, localTransportOverrides, updatedAt: Math.max(template.updatedAt, local?.updatedAt ?? 0) };
  if (overrides.includes("advancedTransport") && localTransportOverrides?.length && merged.transport === template.transport) {
    merged.advancedTransport = mergeTransportOverrides(template.advancedTransport, local?.advancedTransport, localTransportOverrides);
  }
  return { ...merged, ...normalizeConfig(nodeId, merged), fleetGlobal: true, localOverrides: overrides };
}

export function globalProfileTargets(profile: Pick<NodeConfig, "targetNodeIds">, nodeId: string, nodeUuid?: string): boolean {
  return profile.targetNodeIds === undefined || profile.targetNodeIds.includes(nodeId) ||
    (!!nodeUuid && profile.targetNodeIds.includes(nodeUuid));
}

export function effectiveNodeConfigs(nodeId: string, local: NodeConfig[], global: NodeConfig[], nodeUuid?: string): NodeConfig[] {
  const result = local.filter((profile) => !profile.localOverrides?.length);
  const byId = new Map(local.map((profile) => [profile.id, profile]));
  const inherited = global.flatMap((config) => {
    if (!globalProfileTargets(config, nodeId, nodeUuid)) return [];
    const override = byId.get(config.id);
    return override && !override.localOverrides?.length ? [] : [mergeGlobalProfile(nodeId, config, override)];
  });
  const candidates = [...result, ...inherited];
  for (const config of inherited) {
    if (Object.keys(validateConfig(config, result, candidates)).length === 0) result.push(config);
  }
  return result;
}

export const CONFIG_PROTOCOLS: ConfigProtocol[] = ["vless", "vmess", "trojan"];
export const CONFIG_TRANSPORTS: ConfigTransport[] = ["ws", "grpc", "tcp", "httpupgrade", "xhttp"];
export const REALITY_TRANSPORTS: ConfigTransport[] = ["tcp", "xhttp", "grpc"];
export const SHARED_TRANSPORTS: ConfigTransport[] = ["ws", "httpupgrade", "xhttp"];
export const FINGERPRINTS = [
  "chrome", "firefox", "safari", "ios", "android", "edge", "360", "qq",
  "random", "randomized", "randomizednoalpn", "hellofirefox_148", "hellochrome_131",
  "hellochrome_133", "hellochrome_155", "hellosafari_26_3", "unsafe",
];
export const TLS_CURVE_OPTIONS = GLOBAL_CURVE_OPTIONS;
export const DOMAIN_STRATEGIES = [
  "AsIs", "UseIP", "UseIPv4", "UseIPv6", "UseIPv4v6", "UseIPv6v4",
  "ForceIP", "ForceIPv4", "ForceIPv6", "ForceIPv4v6", "ForceIPv6v4",
] as const;
export const TPROXY_MODES = ["off", "redirect", "tproxy"] as const;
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
export const DEFAULT_SNIFF_DEST = ["http", "tls", "quic", "fakedns"];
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

export const FRONT_TLS_PORTS: ReadonlySet<number> = new Set(CF_TLS_PORTS);
export const FRONT_PLAIN_PORTS: ReadonlySet<number> = new Set(CF_HTTP_PORTS);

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

export function isFrontendPort(port: number): boolean {
  return (CF_TLS_PORTS as readonly number[]).includes(port) || (CF_HTTP_PORTS as readonly number[]).includes(port);
}

export function sharesFront(c: Pick<NodeConfig, "security" | "port"> & Partial<Pick<NodeConfig, "directFrontend">>): boolean {
  if (c.directFrontend) return false;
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

export function effectiveHost(c: Pick<NodeConfig, "host" | "address"> & Partial<Pick<NodeConfig, "security" | "fleetGlobal">>, rootDomain: string): string {
  return (c.host || (c.fleetGlobal && c.security === "tls" ? rootDomain : "") || c.address || rootDomain || "").trim();
}

const NAME_RE = /^[\p{L}\p{N} ._\-()]+$/u;
const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$|^\d{1,3}(?:\.\d{1,3}){3}$/i;
const DEST_RE = /^([a-z0-9.-]{1,253}):(\d{1,5})$/;
const SID_RE = /^(?:[0-9a-f]{2}){4,8}$/;
const VLESS_SECRET_RE = /^[A-Za-z0-9._+/-]{1,2048}={0,2}$/;

export function cleanRealityVersion(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(text) && text.split(".").every((part) => Number(part) <= 255) ? text : "";
}

export function cleanCertificatePin(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "";
  const pins = value.trim().split(",");
  if (pins.length > 8) return "";
  const normalized = pins.map((entry) => {
    const trimmed = entry.trim();
    const hex = trimmed.replace(/:/g, "").toLowerCase();
    if (/^[a-f0-9]{64}$/.test(hex)) return hex;
    if (!/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) return "";
    return Array.from(atob(trimmed), (character) => character.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  });
  return normalized.every(Boolean) ? [...new Set(normalized)].join(",") : "";
}

export function cleanLogPath(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9._/-]{1,512}$/.test(text) ? text : "";
}

export function hasControlChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function cleanTlsCipher(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= 2048 && !hasControlChars(text) ? text : "";
}

export function cleanCurves(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item)).filter((item) => (GLOBAL_CURVE_OPTIONS as readonly string[]).includes(item)))];
}

export function cleanSockoptText(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9_.:@-]{1,64}$/.test(text) ? text : "";
}

export function cleanTrustedProxies(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item).trim()).filter((item) => /^[A-Za-z0-9.:/_-]{1,64}$/.test(item)))].slice(0, 16);
}

export function cleanEchConfig(v: unknown): string {
  const value = typeof v === "string" ? v.trim() : "";
  return value.length >= 8 && value.length <= 2048 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : "";
}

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
    | "advancedTransport"
    | "tlsMinVersion"
    | "tlsMaxVersion"
    | "tlsCipherSuites"
    | "tlsMasterKeyLog"
    | "tlsCurvePreferences"
    | "realityMasterKeyLog"
    | "realityLimitFallbackUpload"
    | "realityLimitFallbackDownload"
    | "vlessTestseed"
    | "sockoptTcpMaxSeg"
    | "sockoptMark"
    | "sockoptInterface"
    | "sockoptDialerProxy"
    | "sockoptDomainStrategy"
    | "sockoptTrustedXForwardedFor"
    | "sockoptCustom"
    | "xhttpBufferedPosts"
    | "xhttpHeaderBytes"
    | "wsHeartbeatPeriod"
    | "tlsCertificatePin"
    | "realityMinClientVersion"
    | "realityMaxClientVersion"
    | "wsEarlyData"
    | "realityMaxTimeDiff"
    | "echMode"
    | "echConfigList"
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

type Sibling = Pick<NodeConfig, "id" | "name" | "port"> & Partial<Pick<NodeConfig, "security" | "path" | "enabled" | "transport" | "advancedTransport" | "directFrontend">>;

export function validateConfig(
  c: Pick<NodeConfig, "id" | "name" | "port" | "path" | "transport" | "address" | "host" | "sni"> & Partial<NodeConfig>,
  siblings: readonly Sibling[],
  fallbackCandidates: readonly Sibling[] = siblings,
): ConfigErrors {
  const e: ConfigErrors = {};
  const security = c.security ?? "tls";
  const name = c.name.trim();
  if (!name) e.name = "Name is required";
  else if (name.length > 64) e.name = "Name must be 64 characters or fewer";
  else if (!NAME_RE.test(name)) e.name = "Use letters, numbers, spaces, dots, dashes or brackets";
  else if (siblings.some((s) => s.id !== c.id && s.name.trim().toLowerCase() === name.toLowerCase()))
    e.name = `A config named "${name}" already exists on this node`;
  const advanced = transportObjects(c.advancedTransport ?? {}, c.transport);
  if (security === "ntls" && (advanced.shared?.finalmask || advanced.outbound?.finalmask))
    e.advancedTransport = "FinalMask requires a dedicated TCP profile with TLS or REALITY";
  if (c.transport === "xhttp" && c.xhttpMode !== "packet-up" &&
      (["GET", "HEAD"].includes(String(advanced.shared?.uplinkHTTPMethod)) || ["header", "cookie"].includes(String(advanced.shared?.uplinkDataPlacement))))
    e.advancedTransport = "The selected xHTTP uplink options require packet-up mode";
  if (security === "reality" && c.transport === "tcp") {
    const masks = [...(advanced.shared?.finalmask as { tcp?: unknown[] } | undefined)?.tcp ?? [],
      ...(advanced.outbound?.finalmask as { tcp?: unknown[] } | undefined)?.tcp ?? []];
    if (masks.some((mask) => !["filter", "proxy-protocol", "sudoku"].includes(String((mask as { type?: unknown })?.type ?? "").toLowerCase())))
      e.advancedTransport = "REALITY TCP listeners only accept filter, proxy-protocol or sudoku TCP masks";
  }
  if (c.transport === "xhttp" && c.xhttpMode === "stream-one" && advanced.outbound?.downloadSettings)
    e.advancedTransport = "A separate xHTTP download endpoint requires a mode other than stream-one";
  if (security === "reality" && (advanced.shared?.header as { type?: string } | undefined)?.type === "http")
    e.advancedTransport = "Raw HTTP headers cannot be used with this panel’s REALITY listeners";
  const path = c.path.trim();
  const shared = sharesFront({ security, port: c.port, directFrontend: c.directFrontend });
  const tlsListener = advanced.inbound?.tlsSettings as Record<string, unknown> | undefined;
  if ((tlsListener || advanced.outbound?.tlsSettings) && security !== "tls")
    e.advancedTransport = "TLS settings require TLS security";
  else if (tlsListener && shared)
    e.advancedTransport = "Inbound TLS settings require a dedicated TLS listener";
  else if (tlsListener?.maxVersion === "1.2" && (c.echMode === "node" || (tlsListener.minVersion ?? c.tlsMinVersion) === "1.3"))
    e.advancedTransport = "This listener requires TLS 1.3";
  if (advanced.inbound?.realitySettings && security !== "reality")
    e.advancedTransport = "REALITY settings require REALITY security";
  const reverse = managedReverse(c);
  if (reverse && (security === "ntls" || shared || c.protocol !== "vless" ||
      !["tcp", "ws", "xhttp"].includes(c.transport) || reverse.listenPort === c.port ||
      siblings.some((profile) => profile.enabled !== false && profile.id !== c.id &&
        (profile.port === reverse.listenPort ||
          (profile.transport && managedReverse({ ...profile, transport: profile.transport })?.listenPort === reverse.listenPort))))) {
    e.advancedTransport = "Reverse proxy requires dedicated VLESS TCP, WebSocket or xHTTP with TLS or REALITY and a free loopback port";
  }
  const fallbacks = advanced.inbound?.fallbacks as ManagedFallback[] | undefined;
  if (fallbacks?.length) {
    if (security === "ntls" || (c.protocol !== "vless" && c.protocol !== "trojan") ||
        cleanSecretToken(c.vlessDecryption) || (advanced.shared?.header as { type?: string } | undefined)?.type === "http") {
      e.advancedTransport = "Fallbacks require VLESS or Trojan on raw TCP with TLS or REALITY and VLESS encryption off";
    } else {
      const routes = new Set<string>();
      for (const fallback of fallbacks) {
        const target = fallbackCandidates.find((profile) => profile.id === fallback.profile && profile.id !== c.id);
        const route = [fallback.name?.toLowerCase(), fallback.alpn, fallback.path].join("|");
        if (fallback.port !== undefined && (fallback.port === c.port || (RESERVED_PORTS.has(fallback.port) && ![8081, 8082].includes(fallback.port)))) {
          e.advancedTransport = "Fallback cannot point to its own listener or another reserved service";
          break;
        }
        if (fallback.port === undefined && (!target || target.security !== "ntls" || target.enabled === false || sharesFront({ security: target.security, port: target.port }))) {
          e.advancedTransport = "Each fallback must point to an enabled, dedicated non-TLS profile in this scope";
          break;
        }
        if (routes.has(route)) {
          e.advancedTransport = "Fallback match rules must be unique";
          break;
        }
        routes.add(route);
      }
    }
  }
  const proxyFronts = externalProxyEndpoints(c);
  if (proxyFronts.length && c.transport === "tcp" && (advanced.shared?.header as { type?: string } | undefined)?.type === "http" && c.security !== "reality")
    e.advancedTransport = "Raw HTTP headers cannot be combined with external proxy fronts on a TCP profile";
  if (security === "tls" && shared && (c.tlsMinVersion === "1.3" || c.tlsMaxVersion === "1.2" || c.tlsRejectUnknownSni === "on" || c.tlsSessionResumption === "on" || !!c.tlsCipherSuites || !!c.tlsCurvePreferences?.length || !!c.tlsMasterKeyLog))
    e.tlsMinVersion = "This TLS policy belongs to the shared HTTPS frontend. Choose a dedicated port.";
  if (c.tlsMinVersion === "1.3" && c.tlsMaxVersion === "1.2")
    e.tlsMaxVersion = "Maximum TLS must be at or above the minimum";
  if ((c.tlsCipherSuites ?? "").length > 2048 || hasControlChars(c.tlsCipherSuites ?? ""))
    e.tlsCipherSuites = "Cipher suites must be a single line, up to 2048 characters";
  if (c.tlsMasterKeyLog && !cleanLogPath(c.tlsMasterKeyLog))
    e.tlsMasterKeyLog = "Enter a path using letters, numbers, . _ / -";
  if ((c.tlsCurvePreferences ?? []).some((curve) => !(GLOBAL_CURVE_OPTIONS as readonly string[]).includes(curve)))
    e.tlsCurvePreferences = "Unsupported TLS curve preference";
  if (security === "reality" && c.realityMasterKeyLog && !cleanLogPath(c.realityMasterKeyLog))
    e.realityMasterKeyLog = "Enter a path using letters, numbers, . _ / -";
  if (security === "reality" && c.realityLimitFallbackUpload != null && !cleanTrafficShape(c.realityLimitFallbackUpload))
    e.realityLimitFallbackUpload = "Enter whole numbers: after bytes ≥ 0, bytes/sec and burst ≥ 1";
  if (security === "reality" && c.realityLimitFallbackDownload != null && !cleanTrafficShape(c.realityLimitFallbackDownload))
    e.realityLimitFallbackDownload = "Enter whole numbers: after bytes ≥ 0, bytes/sec and burst ≥ 1";
  if ((c.vlessTestseed?.length ?? 0) > 0 && !cleanTestseed(c.vlessTestseed).length)
    e.vlessTestseed = "testseed needs four whole numbers with the 2nd and 4th above zero";
  if (security === "tls" && c.tlsCertificatePin && !cleanCertificatePin(c.tlsCertificatePin))
    e.tlsCertificatePin = "Enter up to eight comma-separated SHA-256 fingerprints";
  if (c.transport === "ws" && c.wsHeartbeatPeriod != null && cleanOptInt(c.wsHeartbeatPeriod, 0, 600) == null)
    e.wsHeartbeatPeriod = "Enter a whole number from 0 to 600";
  if (security === "reality") {
    const min = cleanRealityVersion(c.realityMinClientVersion);
    const max = cleanRealityVersion(c.realityMaxClientVersion);
    const rank = (version: string) => version.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
    if (c.realityMinClientVersion && !min) e.realityMinClientVersion = "Enter a version like 26.1.1";
    if (c.realityMaxClientVersion && (!max || (min && rank(min) > rank(max))))
      e.realityMaxClientVersion = "Enter a version at or above the minimum";
  }
  if (c.transport === "xhttp") {
    if (c.xhttpBufferedPosts != null && cleanOptInt(c.xhttpBufferedPosts, 1, 512) == null)
      e.xhttpBufferedPosts = "Enter a whole number from 1 to 512";
    if (c.xhttpHeaderBytes != null && cleanOptInt(c.xhttpHeaderBytes, 1024, 1048576) == null)
      e.xhttpHeaderBytes = "Enter a whole number from 1024 to 1048576";
  }
  if (c.transport === "ws" && c.wsEarlyData != null && cleanOptInt(c.wsEarlyData, 0, 8192) == null)
    e.wsEarlyData = "Enter a whole number from 0 to 8192";
  if (security === "reality" && c.realityMaxTimeDiff != null && cleanOptInt(c.realityMaxTimeDiff, 0, 300000) == null)
    e.realityMaxTimeDiff = "Enter a whole number from 0 to 300000";
  if (security === "tls" && (c.echMode === "edge" || c.echMode === "node")) {
    if (c.echMode === "node" && shared) e.echMode = "Node ECH requires a dedicated TLS port";
    if (!cleanEchConfig(c.echConfigList)) e.echConfigList = "Enter a valid public ECH config in Base64";
  }
  if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) e.port = "Port must be 1–65535";
  else if (shared) {
    if (siblings.some((s) => s.enabled !== false && s.id !== c.id && s.port === c.port && s.directFrontend))
      e.port = `Port ${c.port} is reserved by an exclusive Xray profile`;
    else if (!SHARED_TRANSPORTS.includes(c.transport))
      e.port = `Port ${c.port} is used by ${PORT_OWNERS.get(c.port)}; only WS, HTTPUpgrade or xHTTP configs can share it by path`;
    else if (BUILTIN_PATHS.has(path)) e.path = `Path ${path} is used by ${PORT_OWNERS.get(c.port)} on port ${c.port}`;
    else {
      const clash = siblings.find(
        (s) => s.id !== c.id && s.port === c.port && (s.security ?? "tls") === security && (s.path ?? "").trim() === path,
      );
      if (clash) e.path = `Port ${c.port} path ${path} is already routed to "${clash.name}"`;
    }
  } else if (RESERVED_PORTS.has(c.port) && !(c.directFrontend && isFrontendPort(c.port))) e.port = `Port ${c.port} is used by ${PORT_OWNERS.get(c.port)} on this node`;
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
    if (!REALITY_TRANSPORTS.includes(c.transport)) e.transport = "REALITY requires TCP, xHTTP or gRPC";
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
  if ((c.sockoptMode ?? "default") !== "off") {
    if (c.sockoptTcpMaxSeg != null && cleanOptInt(c.sockoptTcpMaxSeg, 536, 8960) == null)
      e.sockoptTcpMaxSeg = "TCP max segment 536–8960";
    if (c.sockoptMark != null && cleanOptInt(c.sockoptMark, 0, 2147483647) == null)
      e.sockoptMark = "SO_MARK 0–2147483647";
    if (c.sockoptInterface && !cleanSockoptText(c.sockoptInterface))
      e.sockoptInterface = "Interface name: letters, numbers, . _ : @ - only";
    if (c.sockoptDialerProxy && !cleanSockoptText(c.sockoptDialerProxy))
      e.sockoptDialerProxy = "Proxy tag: letters, numbers, . _ : @ - only";
    if (c.sockoptDomainStrategy && !(DOMAIN_STRATEGIES as readonly string[]).includes(c.sockoptDomainStrategy))
      e.sockoptDomainStrategy = "Unsupported domain strategy";
    if ((c.sockoptTrustedXForwardedFor ?? []).some((entry) => !/^[A-Za-z0-9.:/_-]{1,64}$/.test(String(entry))))
      e.sockoptTrustedXForwardedFor = "Enter proxy IPs, CIDRs or hostnames, one per line";
    if ((c.sockoptCustom?.length ?? 0) > 0 && cleanCustomSockopt(c.sockoptCustom).length !== (c.sockoptCustom?.length ?? 0))
      e.sockoptCustom = "Each entry needs level, opt (0–65535), type int or str, and value";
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
  flow?: string;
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
    | "advancedTransport"
    | "xmuxMaxConcurrency"
    | "xmuxMaxConnections"
    | "xmuxCMaxReuseTimes"
    | "xmuxHMaxRequestTimes"
    | "xmuxHMaxReusableSecs"
    | "xmuxHKeepAlivePeriod"
  >,
): Record<string, unknown> | null {
  if (c.transport !== "xhttp") return null;
  const advanced = transportObjects(c.advancedTransport ?? {}, c.transport);
  const { tlsSettings: _tls, sockopt: _socket, externalProxy: _proxy, ...sharedClient } = advanced.shared ?? {};
  const { externalProxy: _outProxy, ...obClient } = advanced.outbound ?? {};
  const { tlsSettings: _tls2, sockopt: _socket2, ...transportClient } = obClient;
  const extra = { ...sharedClient, ...transportClient };
  if (c.xmuxMode !== "on" || extra.xmux) return Object.keys(extra).length ? extra : null;
  const maxConcurrency = cleanXmuxRange(c.xmuxMaxConcurrency, XMUX_DEFAULTS.maxConcurrency);
  const maxConnections = cleanXmuxRange(c.xmuxMaxConnections, XMUX_DEFAULTS.maxConnections);
  const cMaxReuseTimes = cleanXmuxRange(c.xmuxCMaxReuseTimes, XMUX_DEFAULTS.cMaxReuseTimes);
  const hMaxRequestTimes = cleanXmuxRange(c.xmuxHMaxRequestTimes, XMUX_DEFAULTS.hMaxRequestTimes);
  const hMaxReusableSecs = cleanXmuxRange(c.xmuxHMaxReusableSecs, XMUX_DEFAULTS.hMaxReusableSecs);
  const hKeepAlivePeriod = cleanOptInt(c.xmuxHKeepAlivePeriod, -1, 86400) ?? XMUX_DEFAULTS.hKeepAlivePeriod;
  return {
    ...extra,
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

export function advancedGrpcMode(c: NodeConfig): boolean {
  const mode = transportObjects(c.advancedTransport ?? {}, c.transport).outbound?.multiMode;
  return typeof mode === "boolean" ? mode : c.grpcClientMulti === "on";
}

type FinalMask = {
  tcp?: Record<string, unknown>[];
  udp?: Record<string, unknown>[];
  quicParams?: Record<string, unknown>;
};
const SERVER_ONLY_MASKS = new Set(["filter", "proxy-protocol"]);
const BRUTAL_RATE = /^\s*\d+(?:\.\d+)?/;

function maskType(mask: unknown): string {
  return typeof (mask as { type?: unknown } | undefined)?.type === "string"
    ? String((mask as { type: string }).type).toLowerCase()
    : "";
}

function dropServerOnlyMasks(mask: FinalMask): FinalMask {
  const out: FinalMask = { ...mask };
  for (const layer of ["tcp", "udp"] as const) {
    const list = out[layer];
    if (!Array.isArray(list)) continue;
    const kept = list.filter((entry) => {
      const type = maskType(entry);
      if (type === "xmc") {
        const settings = (entry as { settings?: Record<string, unknown> }).settings;
        const yggdrasil = settings?.yggdrasil;
        if (yggdrasil && typeof yggdrasil === "object" && !Array.isArray(yggdrasil)) {
          const { allow: _allow, ...rest } = yggdrasil as Record<string, unknown>;
          (entry as { settings: Record<string, unknown> }).settings = { ...settings, yggdrasil: rest };
        }
      }
      return !SERVER_ONLY_MASKS.has(type);
    });
    if (kept.length) out[layer] = kept;
    else delete out[layer];
  }
  return out;
}

function clientQuicParams(listener: Record<string, unknown>): Record<string, unknown> {
  const client: Record<string, unknown> = {};
  let congestionKey = "";
  for (const [key, value] of Object.entries(listener)) {
    const lower = key.toLowerCase();
    if (lower === "brutalup") client.brutalDown = value;
    else if (lower === "brutaldown") client.brutalUp = value;
    else {
      if (lower === "congestion") congestionKey = key;
      client[key] = value;
    }
  }
  const congestion = congestionKey ? client[congestionKey] : undefined;
  if (typeof congestion === "string" && congestion.toLowerCase() === "force-brutal") {
    const rate = String(client.brutalUp ?? "").trim();
    const match = BRUTAL_RATE.exec(rate);
    if (!match || !(Number(match[0]) > 0)) delete client[congestionKey];
  }
  return client;
}

function mergeFinalMasks(base: FinalMask, extra: FinalMask): FinalMask {
  const out: FinalMask = { ...base };
  for (const layer of ["tcp", "udp"] as const) {
    const add = extra[layer];
    if (Array.isArray(add) && add.length) out[layer] = [...(out[layer] ?? []), ...add];
  }
  if (extra.quicParams && !out.quicParams) out.quicParams = extra.quicParams;
  return out;
}

function cleanFinalMask(raw: FinalMask | undefined): FinalMask | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: FinalMask = {};
  if (Array.isArray(raw.tcp) && raw.tcp.length) out.tcp = raw.tcp;
  if (Array.isArray(raw.udp) && raw.udp.length) out.udp = raw.udp;
  if (raw.quicParams && typeof raw.quicParams === "object" && Object.keys(raw.quicParams).length) out.quicParams = raw.quicParams;
  return out.tcp || out.udp || out.quicParams ? out : undefined;
}

/** The FinalMask a client runs: outbound masks first, then the stream-level masks.
 *  Server-only masks are dropped and the listener's QUIC Brutal rates are swapped
 *  because each side sends at its `brutalUp` and receives at its `brutalDown`. */
export function buildClientFinalMask(c: Pick<NodeConfig, "transport" | "advancedTransport">, client = true) {
  const options = transportObjects(c.advancedTransport ?? {}, c.transport);
  const shared = options.shared?.finalmask as FinalMask | undefined;
  const outbound = options.outbound?.finalmask as FinalMask | undefined;
  let merged = mergeFinalMasks(outbound ?? {}, shared ?? {});
  // Clone before projecting so dropping xmc allow-lists or server-only masks
  // never mutates the stored profile options.
  merged = cleanFinalMask(structuredClone(merged)) ?? {};
  if (!Object.keys(merged).length) return undefined;
  if (client) {
    merged = dropServerOnlyMasks(merged);
    if (merged.quicParams) {
      const quic = clientQuicParams(merged.quicParams);
      if (Object.keys(quic).length) merged.quicParams = quic;
      else delete merged.quicParams;
    }
  } else if (merged.quicParams) {
    delete merged.quicParams.udpHop;
    if (!Object.keys(merged.quicParams).length) delete merged.quicParams;
  }
  return Object.keys(merged).length ? merged : undefined;
}

/** FinalMask the node listener runs for this profile (externalProxy endpoints
 *  may merge their own masks over this). */
export function buildSharedFinalMask(c: Pick<NodeConfig, "transport" | "advancedTransport">) {
  const options = transportObjects(c.advancedTransport ?? {}, c.transport);
  const shared = options.shared?.finalmask as FinalMask | undefined;
  const outbound = options.outbound?.finalmask as FinalMask | undefined;
  return cleanFinalMask(mergeFinalMasks(shared ?? {}, outbound ?? {}));
}

export type ExternalProxyEndpoint = {
  dest: string;
  port: number;
  remark?: string;
  forceTls?: "same" | "tls" | "none";
  sni?: string;
  fingerprint?: string;
  alpn?: string[];
  pinnedPeerCertSha256?: string[];
  verifyPeerCertByName?: string;
  echConfigList?: string;
  cipherSuites?: string;
  vlessRoute?: number;
  allowInsecure?: boolean;
};

/** Valid external proxy fronts stored on a profile's stream options. These emit
 *  one share link per entry, each pointing at the front instead of the node. */
export function externalProxyEndpoints(c: Pick<NodeConfig, "transport" | "advancedTransport">): ExternalProxyEndpoint[] {
  const options = transportObjects(c.advancedTransport ?? {}, c.transport);
  const raw = options.shared?.externalProxy;
  if (!Array.isArray(raw)) return [];
  const out: ExternalProxyEndpoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const dest = typeof row.dest === "string" ? row.dest.trim().toLowerCase() : "";
    if (!dest) continue;
    const port = Number(row.port);
    const entry: ExternalProxyEndpoint = {
      dest,
      port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 443,
      forceTls: row.forceTls === "tls" || row.forceTls === "none" ? row.forceTls : "same",
    };
    if (typeof row.remark === "string" && row.remark.trim()) entry.remark = row.remark.trim().slice(0, 128);
    if (typeof row.sni === "string" && row.sni.trim()) entry.sni = row.sni.trim().toLowerCase();
    if (typeof row.fingerprint === "string" && FINGERPRINTS.includes(row.fingerprint)) entry.fingerprint = row.fingerprint;
    if (Array.isArray(row.alpn)) {
      const alpn = row.alpn.map((x) => String(x)).filter((x) => ["h3", "h2", "http/1.1"].includes(x)).slice(0, 3);
      if (alpn.length) entry.alpn = [...new Set(alpn)];
    }
    if (Array.isArray(row.pinnedPeerCertSha256)) {
      const pins = row.pinnedPeerCertSha256.map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean).slice(0, 8);
      if (pins.length) entry.pinnedPeerCertSha256 = pins;
    }
    if (typeof row.verifyPeerCertByName === "string" && row.verifyPeerCertByName.trim()) entry.verifyPeerCertByName = row.verifyPeerCertByName.trim();
    if (typeof row.echConfigList === "string" && row.echConfigList.trim()) entry.echConfigList = row.echConfigList.trim();
    if (typeof row.cipherSuites === "string" && row.cipherSuites.trim()) entry.cipherSuites = row.cipherSuites.trim();
    if (typeof row.vlessRoute === "number" && Number.isInteger(row.vlessRoute) && row.vlessRoute >= 0 && row.vlessRoute <= 65535) entry.vlessRoute = row.vlessRoute;
    if (typeof row.allowInsecure === "boolean") entry.allowInsecure = row.allowInsecure;
    out.push(entry);
  }
  return out;
}

function applyVlessRoute(id: string, route: number | undefined): string {
  if (route === undefined) return id;
  const hex = id.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) return id;
  const bytes = hex.slice(0, 32).split("");
  const hi = (route >> 8).toString(16).padStart(2, "0");
  const lo = (route & 0xff).toString(16).padStart(2, "0");
  bytes[12] = hi[0]; bytes[13] = hi[1]; bytes[14] = lo[0]; bytes[15] = lo[1];
  const plain = bytes.join("").toLowerCase();
  return `${plain.slice(0, 8)}-${plain.slice(8, 12)}-${plain.slice(12, 16)}-${plain.slice(16, 20)}-${plain.slice(20)}`;
}

/** One link per external proxy entry, or the single node link without any. */
export function buildConfigLinks(
  c: NodeConfig,
  a: LinkAccount,
  rootDomain: string,
  remark: string,
  realityPublicKey = "",
): { link: string; endpoint?: ExternalProxyEndpoint; remark: string }[] {
  const endpoints = externalProxyEndpoints(c);
  if (!endpoints.length) return [{ link: buildConfigLink(c, a, rootDomain, remark, realityPublicKey), remark }];
  return endpoints.map((endpoint) => {
    const epRemark = endpoint.remark ? `${remark} - ${endpoint.remark}` : remark;
    return { endpoint, remark: epRemark, link: buildConfigLink(c, a, rootDomain, epRemark, realityPublicKey, endpoint) };
  });
}

export function buildConfigLink(
  c: NodeConfig,
  a: LinkAccount,
  rootDomain: string,
  remark: string,
  realityPublicKey = "",
  endpoint?: ExternalProxyEndpoint,
): string {
  const force = endpoint?.forceTls && endpoint.forceTls !== "same" ? endpoint.forceTls : undefined;
  const targetSecurity = force ?? c.security;
  const baseTls = c.security === "tls";
  const baseReality = c.security === "reality";
  const tls = targetSecurity === "tls";
  const reality = targetSecurity === "reality";
  const host = effectiveHost(c, rootDomain);
  const dial = endpoint ? endpoint.dest : (c.address || host).trim();
  const port = endpoint ? endpoint.port : c.port;
  const net = c.transport;
  const grpcMode = (advancedGrpcMode(c)) ? "multi" : "gun";
  const advanced = transportObjects(c.advancedTransport ?? {}, net);
  const earlyData = net === "ws" ? cleanOptInt(c.wsEarlyData, 1, 8192)
    : net === "httpupgrade" ? cleanOptInt(advanced.outbound?.earlyData, 1, 8192) : null;
  const path = earlyData ? c.path + "?ed=" + earlyData : c.path;
  let fp = (tls && endpoint?.fingerprint) || c.fingerprint || "chrome";
  const rawId = c.protocol === "trojan" ? (a.password || a.uuid || "") : (a.uuid || "");
  const id = !reality && c.protocol === "vless" ? applyVlessRoute(rawId, endpoint?.vlessRoute) : rawId;
  const hh = net === "tcp" ? "" : cleanHeaderHost(c.headerHost);
  const xhttpMode = XHTTP_MODES.includes(c.xhttpMode as ConfigXhttpMode) ? (c.xhttpMode as ConfigXhttpMode) : "auto";
  const clientVerification = (advanced.outbound?.tlsSettings as { verifyPeerCertByName?: string } | undefined)?.verifyPeerCertByName;
  const vlessEnc = c.protocol === "vless" ? cleanSecretToken(c.vlessEncryption) || "none" : "none";
  const xhttpExtra = buildXhttpExtra(c);
  const finalmask = buildClientFinalMask(c);
  const rawHeader = advanced.shared?.header as { type?: string; request?: { path?: string[]; headers?: { Host?: string[] } } } | undefined;
  const rawHttp = rawHeader?.type === "http" && !reality && !(force === "tls");
  const rawHttpPath = rawHeader?.request?.path?.[0];
  const rawHttpHost = rawHeader?.request?.headers?.Host?.[0];
  const flow = c.vlessDisableFlow ? "" : !rawHttp && (a.flow === "xtls-rprx-vision" || a.flow === "xtls-rprx-vision-udp443") ? a.flow : "";
  if (reality) {
    const names = c.realityServerNames ?? [];
    const q = new URLSearchParams();
    if (c.protocol === "vless") q.set("encryption", vlessEnc);
    q.set("type", net);
    q.set("security", "reality");
    if (finalmask) q.set("fm", JSON.stringify(finalmask));
    q.set("sni", names.includes(c.sni) ? c.sni : names[0] || "");
    q.set("fp", fp);
    q.set("pbk", realityPublicKey);
    if (c.realityMldsaVerify) q.set("pqv", c.realityMldsaVerify);
    q.set("sid", (c.realityShortIds ?? [])[0] || "");
    if (net === "tcp") {
      q.set("headerType", "none");
      q.set("spx", realityTcpSpiderPath(c.realitySpiderX));
      if (c.protocol === "vless" && flow) q.set("flow", flow);
    } else if (net === "grpc") {
      q.set("serviceName", c.path);
      q.set("mode", grpcMode);
      if (advanced.outbound?.authority || hh) q.set("authority", String(advanced.outbound?.authority || hh));
    } else {
      q.set("path", c.path || "/");
      q.set("mode", xhttpMode);
      if (hh) q.set("host", hh);
      if (xhttpExtra) q.set("extra", JSON.stringify(xhttpExtra));
    }
    if (c.protocol === "vmess") {
      const { type: _type, security: _security, ...params } = Object.fromEntries(q);
      return "vmess://" + b64(JSON.stringify({
        ...params, v: "2", ps: remark, add: dial, port: String(port), id, aid: "0",
        scy: c.vmessCipher || "auto", net, tls: "reality", type: net === "grpc" ? grpcMode : "none",
        ...(net === "grpc" ? { path: c.path, host: String(advanced.outbound?.authority || hh || host) } : {}),
      }));
    }
    return `${c.protocol}://${c.protocol === "trojan" ? encodeURIComponent(id) : id}@${dial}:${port}?${q.toString()}#${encodeURIComponent(remark)}`;
  }
  const sni = tls ? ((endpoint?.sni || "") || effectiveSni(c, rootDomain)) : "";
  const defaultAlpn = net === "grpc" ? "h2" : net === "xhttp" ? "" : "http/1.1";
  const cs = tls && endpoint?.cipherSuites ? endpoint.cipherSuites : "";
  // uTLS fingerprint drops the custom cipher list; an endpoint that pins suites
  // without naming a fingerprint needs the fingerprint-less implementation.
  if (tls && cs && !endpoint?.fingerprint) fp = "unsafe";
  const alpn = (tls && endpoint?.alpn?.length ? endpoint.alpn.join(",") : c.alpn) || defaultAlpn;
  const epPins = tls && endpoint?.pinnedPeerCertSha256?.length
    ? cleanCertificatePin(endpoint.pinnedPeerCertSha256.join(",")) : "";
  const certPin = tls ? (epPins || cleanCertificatePin(c.tlsCertificatePin)) : "";
  const echBase = c.echMode === "edge" || c.echMode === "node" ? cleanEchConfig(c.echConfigList) : "";
  const ech = tls ? (echBase || (endpoint?.echConfigList ? cleanEchConfig(endpoint.echConfigList) : "")) : "";
  const verification = tls ? ((endpoint?.verifyPeerCertByName || "") || clientVerification) : "";
  if (c.protocol === "vmess") {
    const cfg: Record<string, string> = {
      v: "2", ps: remark, add: dial, port: String(port), id, aid: "0", scy: c.vmessCipher || "auto",
      net, type: net === "grpc" ? grpcMode : rawHttp ? "http" : "none", host: rawHttpHost || hh || host, tls: tls ? "tls" : "",
    };
    if (tls) cfg.sni = sni;
    if (finalmask) cfg.fm = JSON.stringify(finalmask);
    if (net !== "tcp" && path) cfg.path = path;
    if (net === "tcp" && rawHttp && rawHttpPath) cfg.path = rawHttpPath;
    if (net === "xhttp") {
      cfg.mode = xhttpMode;
      if (xhttpExtra) cfg.extra = JSON.stringify(xhttpExtra);
    }
    if (tls) {
      cfg.fp = fp;
      if (ech) cfg.ech = ech;
      if (certPin) cfg.pcs = certPin;
      if (verification) cfg.vcn = verification;
      if (alpn) cfg.alpn = alpn;
      if (cs) cfg.cs = cs;
      if (endpoint?.allowInsecure) cfg.allowInsecure = "1";
    }
    return "vmess://" + b64(JSON.stringify(cfg));
  }
  const q = new URLSearchParams();
  if (c.protocol === "vless") q.set("encryption", vlessEnc);
  q.set("type", net);
  q.set("security", tls ? "tls" : "none");
  if (finalmask) q.set("fm", JSON.stringify(finalmask));
  q.set("host", rawHttpHost || hh || host);
  if (tls) {
    q.set("sni", sni);
    if (alpn) q.set("alpn", alpn);
    q.set("fp", fp);
    if (ech) q.set("ech", ech);
    if (certPin) q.set("pcs", certPin);
    if (verification) q.set("vcn", verification);
    if (cs) q.set("cs", cs);
    if (endpoint?.allowInsecure) q.set("allowInsecure", "1");
  }
  if (net === "grpc") {
    q.set("serviceName", c.path);
    q.set("mode", grpcMode);
    q.set("authority", String(advanced.outbound?.authority || hh || host));
  } else if (net !== "tcp" && path) q.set("path", path);
  if (net === "xhttp") {
    q.set("mode", xhttpMode);
    if (xhttpExtra) q.set("extra", JSON.stringify(xhttpExtra));
  }
  if (net === "tcp" && rawHttp) {
    q.set("headerType", "http");
    if (rawHttpPath) q.set("path", rawHttpPath);
  }
  if (c.protocol === "vless" && tls && net === "tcp" && flow) q.set("flow", flow);
  return `${c.protocol}://${id}@${dial}:${port}?${q.toString()}#${encodeURIComponent(remark)}`;
}


export function managedReverse(c: Pick<NodeConfig, "transport" | "advancedTransport">) {
  return transportObjects(c.advancedTransport ?? {}, c.transport).inbound?.reverseProxy as {
    listenPort: number; targetHost: string; targetPort: number;
  } | undefined;
}

export function buildConfigOutbound(
  c: NodeConfig,
  account: LinkAccount,
  root: string,
  realityPublicKey = "",
): Record<string, unknown> {
  const host = effectiveHost(c, root);
  const address = c.address || host;
  const requestHost = cleanHeaderHost(c.headerHost) || host;
  const overrides = transportObjects(c.advancedTransport ?? {}, c.transport);
  const options = { ...overrides.shared, ...overrides.outbound };
  const settingsKey = transportSchema[c.transport].settings;
  const security = c.security === "ntls" ? "none" : c.security;
  const { earlyData, tlsSettings, sockopt, finalmask: _finalmask, externalProxy: _externalProxy, ...clientSettings } = options;
  const finalmask = buildClientFinalMask(c);
  const early = c.transport === "ws" ? c.wsEarlyData : c.transport === "httpupgrade" ? earlyData : undefined;
  const path = c.path + (typeof early === "number" && early > 0 ? "?ed=" + early : "");
  const stream: Record<string, unknown> = { network: c.transport, security, ...(sockopt ? { sockopt } : {}), ...(finalmask ? { finalmask } : {}) };
  if (c.transport === "xhttp") {
    const extra = buildXhttpExtra(c);
    stream[settingsKey] = { path, host: requestHost, mode: c.xhttpMode ?? "auto", ...(extra ? { extra } : {}) };
  } else if (c.transport === "grpc") {
    stream[settingsKey] = { serviceName: path, authority: requestHost, multiMode: advancedGrpcMode(c), ...clientSettings };
  } else if (c.transport === "tcp") {
    stream[settingsKey] = { header: { type: "none" }, ...clientSettings };
  } else {
    stream[settingsKey] = { path, host: requestHost, ...clientSettings };
  }
  if (c.security === "tls") {
    const defaultAlpn = c.transport === "grpc" ? "h2" : c.transport === "xhttp" ? "" : "http/1.1";
    const alpn = c.alpn || defaultAlpn;
    const ech = c.echMode === "node" || c.echMode === "edge" ? cleanEchConfig(c.echConfigList) : "";
    const pin = cleanCertificatePin(c.tlsCertificatePin);
    const pins = pin ? pin.split(",") : [];
    stream.tlsSettings = {
      serverName: effectiveSni(c, root),
      fingerprint: c.fingerprint || "chrome",
      ...(alpn ? { alpn: alpn.split(",") } : {}),
      ...(ech ? { echConfigList: ech } : {}),
      ...(pins.length ? { pinnedPeerCertSha256: pins } : {}),
      ...(c.tlsDisableSystemRoot === "on" ? { disableSystemRoot: true } : {}),
      ...(c.tlsMasterKeyLog ? { masterKeyLog: c.tlsMasterKeyLog } : {}),
      ...(tlsSettings as Record<string, unknown> | undefined),
    };
  } else if (c.security === "reality") {
    const names = c.realityServerNames ?? [];
    stream.realitySettings = {
      serverName: names.includes(c.sni) ? c.sni : names[0] || "",
      fingerprint: c.fingerprint || "chrome",
      publicKey: realityPublicKey,
      shortId: c.realityShortIds?.[0] || "",
      ...(c.transport === "tcp" ? { spiderX: realityTcpSpiderPath(c.realitySpiderX) } : {}),
      ...(c.realityMldsaVerify ? { mldsa65Verify: c.realityMldsaVerify } : {}),
    };
  }
  const rawHttp = (overrides.shared?.header as { type?: string } | undefined)?.type === "http";
  const flow = !c.vlessDisableFlow && c.protocol === "vless" && c.transport === "tcp" && security !== "none" && !rawHttp &&
    ["xtls-rprx-vision", "xtls-rprx-vision-udp443"].includes(account.flow ?? "") ? account.flow : "";
  const endpoint = { address, port: c.port };
  const reverse = managedReverse(c);
  const settings = reverse && c.protocol === "vless"
    ? { ...endpoint, id: account.uuid || "", encryption: cleanSecretToken(c.vlessEncryption) || "none",
      ...(flow ? { flow } : {}), reverse: { tag: "reverse-in-" + c.id } }
    : c.protocol === "trojan"
    ? { servers: [{ ...endpoint, password: account.password || account.uuid || "" }] }
    : { vnext: [{ ...endpoint, users: [{
      id: account.uuid || "",
      ...(c.protocol === "vmess"
        ? { alterId: 0, security: c.vmessCipher || "auto" }
        : { encryption: cleanSecretToken(c.vlessEncryption) || "none", ...(flow ? { flow } : {}) }),
    }] }] };
  const mux = c.transport !== "xhttp" && c.muxMode && c.muxMode !== "default" && !flow
    ? { mux: {
      enabled: c.muxMode === "on",
      ...(c.muxMode === "on" ? { concurrency: c.muxConcurrency ?? DEFAULT_MUX_CONCURRENCY } : {}),
      ...(c.muxMode === "on" && c.transport !== "grpc" && c.protocol !== "trojan" && !reverse && c.xudpConcurrency != null
        ? { xudpConcurrency: c.xudpConcurrency, xudpProxyUDP443: c.xudpUdp443 ?? "reject" } : {}),
    } }
    : {};
  return { protocol: c.protocol, settings, streamSettings: stream, ...mux };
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
    advancedTransport: transportObjects(r.advancedTransport ?? {}, transport),
    security,
    address: String(r.address || "").trim().toLowerCase(),
    host: String(r.host || "").trim().toLowerCase(),
    sni: String(r.sni || "").trim().toLowerCase(),
    port: Number(r.port) || 0,
    path: transport === "tcp" ? "" : String(r.path ?? ""),
    allowInsecure: false,
    tlsMinVersion: security === "tls" && (r.tlsMinVersion === "1.2" || r.tlsMinVersion === "1.3") ? r.tlsMinVersion : "default",
    tlsRejectUnknownSni: security === "tls" ? cleanFeatureToggle(r.tlsRejectUnknownSni) : "default",
    xhttpBufferedPosts: transport === "xhttp" ? cleanOptInt(r.xhttpBufferedPosts, 1, 512) : null,
    xhttpHeaderBytes: transport === "xhttp" ? cleanOptInt(r.xhttpHeaderBytes, 1024, 1048576) : null,
    xhttpSseHeader: transport === "xhttp" ? cleanFeatureToggle(r.xhttpSseHeader) : "default",
    wsHeartbeatPeriod: transport === "ws" ? cleanOptInt(r.wsHeartbeatPeriod, 0, 600) : null,
    tlsSessionResumption: security === "tls" ? cleanFeatureToggle(r.tlsSessionResumption) : "default",
    tlsCertificatePin: security === "tls" ? cleanCertificatePin(r.tlsCertificatePin) : "",
    tlsMaxVersion: security === "tls" && (r.tlsMaxVersion === "1.2" || r.tlsMaxVersion === "1.3") ? r.tlsMaxVersion : "default",
    tlsCipherSuites: security === "tls" ? cleanTlsCipher(r.tlsCipherSuites) : "",
    tlsMasterKeyLog: security === "tls" ? cleanLogPath(r.tlsMasterKeyLog) : "",
    tlsCurvePreferences: security === "tls" ? cleanCurves(r.tlsCurvePreferences) : [],
    tlsDisableSystemRoot: security === "tls" ? cleanFeatureToggle(r.tlsDisableSystemRoot) : "default",
    realityMasterKeyLog: security === "reality" ? cleanLogPath(r.realityMasterKeyLog) : "",
    realityLimitFallbackUpload: security === "reality" ? cleanTrafficShape(r.realityLimitFallbackUpload) : null,
    realityLimitFallbackDownload: security === "reality" ? cleanTrafficShape(r.realityLimitFallbackDownload) : null,
    vlessDisableFlow: r.vlessDisableFlow === true,
    vlessTestseed: cleanTestseed(r.vlessTestseed),
    realityMinClientVersion: security === "reality" ? cleanRealityVersion(r.realityMinClientVersion) : "",
    realityMaxClientVersion: security === "reality" ? cleanRealityVersion(r.realityMaxClientVersion) : "",
    wsEarlyData: transport === "ws" ? cleanOptInt(r.wsEarlyData, 0, 8192) : null,
    grpcClientMulti: transport === "grpc" ? cleanFeatureToggle(r.grpcClientMulti) : "default",
    vmessCipher: protocol === "vmess" && (r.vmessCipher === "aes-128-gcm" || r.vmessCipher === "chacha20-poly1305") ? r.vmessCipher : "auto",
    realityMaxTimeDiff: security === "reality" ? cleanOptInt(r.realityMaxTimeDiff, 0, 300000) : null,
    publishInSubscription: r.publishInSubscription !== false,
    echMode: security === "tls" && (r.echMode === "edge" || r.echMode === "node" || r.echMode === "off") ? r.echMode : "default",
    echConfigList: security === "tls" && (r.echMode === "edge" || r.echMode === "node") ? cleanEchConfig(r.echConfigList) : "",
    enabled: r.enabled !== false,
    createdAt: Number(r.createdAt) || Date.now(),
    updatedAt: Number(r.updatedAt) || Date.now(),
    alpn: ALPN_OPTIONS.includes(String(r.alpn ?? "")) ? String(r.alpn ?? "") : "",
    fingerprint: FINGERPRINTS.includes(String(r.fingerprint ?? "")) ? String(r.fingerprint) : "chrome",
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
    sockoptTcpNoDelay: cleanFeatureToggle(r.sockoptTcpNoDelay),
    sockoptTcpMptcp: cleanFeatureToggle(r.sockoptTcpMptcp),
    sockoptTcpCongestion: cleanCongestion(r.sockoptTcpCongestion),
    sockoptTcpKeepAliveIdle: cleanOptInt(r.sockoptTcpKeepAliveIdle, -1, 86400),
    sockoptTcpKeepAliveInterval: cleanOptInt(r.sockoptTcpKeepAliveInterval, -1, 86400),
    sockoptAcceptProxyProtocol: cleanFeatureToggle(r.sockoptAcceptProxyProtocol),
    sockoptTcpWindowClamp: cleanOptInt(r.sockoptTcpWindowClamp, 0, 1048576),
    sockoptTcpUserTimeout: cleanOptInt(r.sockoptTcpUserTimeout, 0, 3600000),
    sockoptTcpMaxSeg: cleanOptInt(r.sockoptTcpMaxSeg, 536, 8960),
    sockoptMark: cleanOptInt(r.sockoptMark, 0, 2147483647),
    sockoptTproxy: r.sockoptTproxy === "redirect" || r.sockoptTproxy === "tproxy" ? r.sockoptTproxy : "off",
    sockoptPenetrate: cleanFeatureToggle(r.sockoptPenetrate),
    sockoptV6Only: cleanFeatureToggle(r.sockoptV6Only),
    sockoptInterface: cleanSockoptText(r.sockoptInterface),
    sockoptDialerProxy: cleanSockoptText(r.sockoptDialerProxy),
    sockoptDomainStrategy: (DOMAIN_STRATEGIES as readonly string[]).includes(String(r.sockoptDomainStrategy ?? "")) ? String(r.sockoptDomainStrategy) : "",
    sockoptTrustedXForwardedFor: cleanTrustedProxies(r.sockoptTrustedXForwardedFor),
    sockoptCustom: cleanCustomSockopt(r.sockoptCustom),
    allocateStrategy,
    allocateRefresh: allocateStrategy === "default" ? null : cleanOptInt(r.allocateRefresh, 1, 1440),
    allocateConcurrency: allocateStrategy === "default" ? null : cleanOptInt(r.allocateConcurrency, 1, 1024),
    muxMode,
    directFrontend: r.directFrontend === true && isFrontendPort(Number(r.port)),
    muxConcurrency: muxMode === "on" ? cleanOptInt(r.muxConcurrency, 1, MUX_MAX_CONCURRENCY) : null,
    xudpConcurrency: muxMode === "on" && transport !== "grpc" && protocol !== "trojan" ? cleanOptInt(r.xudpConcurrency, 0, MUX_MAX_CONCURRENCY) : null,
    xudpUdp443: r.xudpUdp443 === "allow" || r.xudpUdp443 === "skip" ? r.xudpUdp443 : "reject",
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
  if (Array.isArray(r.localOverrides)) {
    const keys = new Set(Object.keys(out));
    for (const key of ["realityDest", "realityServerNames", "realityShortIds", "realitySpiderX", "realityDefaultDest", "realityDefaultServerNames", "realityMldsaSeed", "realityMldsaVerify", "echServerKey"]) keys.add(key);
    out.localOverrides = [...new Set(r.localOverrides.filter((key) => keys.has(key) && !CONFIG_METADATA.has(key)))];
    if (out.localOverrides.includes("advancedTransport") && r.localTransportOverrides) {
      out.localTransportOverrides = transportOverridePaths(r.localTransportOverrides);
    }
  }
  if (Array.isArray(r.targetNodeIds)) {
    out.targetNodeIds = [...new Set(r.targetNodeIds.filter((id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id)))];
  }
  if (security === "tls" && out.echMode === "node") {
    out.echServerKey = r.echServerKey === PROFILE_SECRET_STORED ? PROFILE_SECRET_STORED : (typeof r.echServerKey === "string" && /^[A-Za-z0-9+/]{8,4096}={0,2}$/.test(r.echServerKey) ? r.echServerKey : "");
  }
  if (security === "reality") {
    out.realityMldsaSeed = r.realityMldsaSeed === PROFILE_SECRET_STORED || /^[A-Za-z0-9_-]{43}$/.test(r.realityMldsaSeed ?? "") ? r.realityMldsaSeed : "";
    out.realityMldsaVerify = /^[A-Za-z0-9_-]{2603}$/.test(r.realityMldsaVerify ?? "") ? r.realityMldsaVerify : "";
  }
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
