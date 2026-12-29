// Panel-wide Xray protocol settings, mirrored to nodes in `policy.xraySettings`
// and applied by the node generator as defaults (per-profile settings override).
// Browser-safe: imported by the `/protocols` UI and the server policy builder.

export const GLOBAL_XRAY_SETTINGS_KEY = "globalXray.v1";

export type GlobalSniffingMode = "auto" | "on" | "off";
export type TrafficShape = { afterBytes: number; bytesPerSec: number; burstBytesPerSec: number };
export const CUSTOM_SOCKOPT_SYSTEMS = ["bool", "linux", "windows", "darwin"] as const;
export const CUSTOM_SOCKOPT_NETWORKS = ["tcp", "udp", "tcp4", "tcp6", "udp4", "udp6"] as const;
export type CustomSockoptEntry = {
  system?: boolean | "linux" | "windows" | "darwin";
  network?: "tcp" | "udp" | "tcp4" | "tcp6" | "udp4" | "udp6";
  type?: "int" | "str";
  level: number;
  opt: number;
  value: number | string;
};

export interface GlobalXraySettings {
  sniffingMode: GlobalSniffingMode;
  sniffingDest: string[];
  sniffingMetadataOnly: boolean;
  sniffingRouteOnly: boolean;
  sniffingDomainsExcluded: string[];
  sniffingIpsExcluded: string[];
  /** Allow XTLS Vision on raw TCP TLS/REALITY listeners. */
  vlessVision: boolean;
  /** Suppress flow everywhere (links, node inbounds) like 3x-ui's disableFlow. */
  vlessDisableFlow: boolean;
  /** VLESS `testseed` — four non-negative integers; seed[1] and seed[3] > 0. */
  vlessTestseed: number[];
  tlsMinVersion: "1.2" | "1.3";
  tlsMaxVersion: "1.2" | "1.3";
  tlsCipherSuites: string;
  tlsCurvePreferences: string[];
  tlsSessionResumption: boolean;
  tlsRejectUnknownSni: boolean;
  tlsMasterKeyLog: string;
  /** Client side: ignore the system root CA store (with pinned certs). */
  tlsDisableSystemRoot: boolean;
  tlsCertificatePin: string;
  realityMasterKeyLog: string;
  realityFallbackUpload: TrafficShape | null;
  realityFallbackDownload: TrafficShape | null;
  sockoptTcpFastOpen: boolean;
  sockoptTcpNoDelay: boolean;
  sockoptTcpMptcp: boolean;
  sockoptTcpCongestion: string;
  sockoptTcpKeepAliveIdle: number;
  sockoptTcpKeepAliveInterval: number;
  sockoptTcpUserTimeout: number | null;
  sockoptTcpWindowClamp: number | null;
  sockoptTcpMaxSeg: number | null;
  sockoptMark: number | null;
  sockoptTproxy: "off" | "redirect" | "tproxy";
  sockoptCustom: CustomSockoptEntry[];
  fingerprint: string;
}

export const GLOBAL_SNIFF_PROTOCOLS = ["http", "tls", "quic", "fakedns"] as const;
export const GLOBAL_CURVE_OPTIONS = ["X25519", "X25519MLKEM768", "CurveP256", "CurveP384", "CurveP521"] as const;
export const GLOBAL_FINGERPRINTS = [
  "chrome", "firefox", "safari", "ios", "android", "edge", "360", "qq",
  "random", "randomized", "randomizednoalpn", "unsafe",
  "hellofirefox_148", "hellochrome_131", "hellochrome_133", "hellochrome_155", "hellosafari_26_3",
] as const;
export const GLOBAL_TPROXY_MODES = ["off", "redirect", "tproxy"] as const;
export const GLOBAL_DOMAIN_STRATEGIES = [
  "AsIs", "UseIP", "UseIPv4", "UseIPv6", "UseIPv4v6", "UseIPv6v4",
  "ForceIP", "ForceIPv4", "ForceIPv6", "ForceIPv4v6", "ForceIPv6v4",
] as const;

export const DEFAULT_GLOBAL_XRAY_SETTINGS: GlobalXraySettings = {
  sniffingMode: "auto",
  sniffingDest: ["http", "tls", "quic", "fakedns"],
  sniffingMetadataOnly: false,
  sniffingRouteOnly: false,
  sniffingDomainsExcluded: [],
  sniffingIpsExcluded: [],
  vlessVision: true,
  vlessDisableFlow: false,
  vlessTestseed: [],
  tlsMinVersion: "1.2",
  tlsMaxVersion: "1.3",
  tlsCipherSuites: "",
  tlsCurvePreferences: [],
  tlsSessionResumption: false,
  tlsRejectUnknownSni: false,
  tlsMasterKeyLog: "",
  tlsDisableSystemRoot: false,
  tlsCertificatePin: "",
  realityMasterKeyLog: "",
  realityFallbackUpload: null,
  realityFallbackDownload: null,
  sockoptTcpFastOpen: true,
  sockoptTcpNoDelay: true,
  sockoptTcpMptcp: false,
  sockoptTcpCongestion: "bbr",
  sockoptTcpKeepAliveIdle: 30,
  sockoptTcpKeepAliveInterval: 15,
  sockoptTcpUserTimeout: null,
  sockoptTcpWindowClamp: null,
  sockoptTcpMaxSeg: null,
  sockoptMark: null,
  sockoptTproxy: "off",
  sockoptCustom: [],
  fingerprint: "chrome",
};

const SAFE_LOG_PATH = /^[A-Za-z0-9._/-]{1,512}$/;
const CONGESTION_RE = /^[a-z0-9_]{1,24}$/;
const DOMAIN_RULE_RE = /^[a-z0-9*_.-]{1,253}$/i;
const REGEXP_RULE_RE = /^regexp:.+$/i;

function intOrNull(value: unknown, lo: number, hi: number): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= lo && n <= hi ? n : null;
}

function hasControlChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function cleanTrafficShape(value: unknown): TrafficShape | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const afterBytes = intOrNull(row.afterBytes, 0, 1_000_000_000_000);
  const bytesPerSec = intOrNull(row.bytesPerSec, 1, 100_000_000_000);
  const burstBytesPerSec = intOrNull(row.burstBytesPerSec, 1, 100_000_000_000);
  if (afterBytes === null || bytesPerSec === null || burstBytesPerSec === null) return null;
  return { afterBytes, bytesPerSec, burstBytesPerSec };
}

export function cleanTestseed(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== 4) return [];
  const seed = value.map((entry) => (typeof entry === "string" && entry.trim() !== "" ? Number(entry) : entry));
  if (!seed.every((entry) => typeof entry === "number" && Number.isInteger(entry) && entry >= 0 && entry <= 2_147_483_647)) return [];
  return seed[1] > 0 && seed[3] > 0 ? (seed as number[]) : [];
}

export function cleanCustomSockopt(value: unknown): CustomSockoptEntry[] {
  if (!Array.isArray(value)) return [];
  const out: CustomSockoptEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const level = intOrNull(row.level, 0, 65535);
    const opt = intOrNull(row.opt, 0, 65535);
    if (level === null || opt === null) continue;
    const kind = row.type === "str" ? "str" : "int";
    let normalized: number | string;
    if (kind === "int") {
      const n = intOrNull(row.value, -2_147_483_648, 2_147_483_647);
      if (n === null) continue;
      normalized = n;
    } else {
      const text = String(row.value ?? "");
      if (!text || text.length > 256 || hasControlChars(text)) continue;
      normalized = text;
    }
    const entry: CustomSockoptEntry = { level, opt, type: kind, value: normalized };
    if (row.system === true || (typeof row.system === "string" && (CUSTOM_SOCKOPT_SYSTEMS as readonly string[]).includes(row.system)))
      entry.system = row.system as CustomSockoptEntry["system"];
    else if (row.system === false) entry.system = false;
    if (typeof row.network === "string" && (CUSTOM_SOCKOPT_NETWORKS as readonly string[]).includes(row.network))
      entry.network = row.network as CustomSockoptEntry["network"];
    out.push(entry);
    if (out.length >= 16) break;
  }
  return out;
}

function cleanRules(value: unknown, test: (text: string) => boolean): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item).trim()).filter((text) => text && text.length <= 512 && test(text)))].slice(0, 64);
}

export function cleanGlobalXraySettings(raw: unknown): GlobalXraySettings {
  const d = DEFAULT_GLOBAL_XRAY_SETTINGS;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...d, sniffingDest: [...d.sniffingDest], sniffingDomainsExcluded: [], sniffingIpsExcluded: [], vlessTestseed: [], tlsCurvePreferences: [], sockoptCustom: [] };
  const r = raw as Record<string, unknown>;
  const minVersion = r.tlsMinVersion === "1.3" ? "1.3" : "1.2";
  const maxVersion = r.tlsMaxVersion === "1.2" ? "1.2" : "1.3";
  const pins = typeof r.tlsCertificatePin === "string" ? r.tlsCertificatePin.trim().slice(0, 800) : "";
  const masterKeyLog = (value: unknown) => {
    const text = typeof value === "string" ? value.trim() : "";
    return text && SAFE_LOG_PATH.test(text) ? text : "";
  };
  const dest = Array.isArray(r.sniffingDest)
    ? [...new Set(r.sniffingDest.map((x) => String(x).trim().toLowerCase()).filter((x) => (GLOBAL_SNIFF_PROTOCOLS as readonly string[]).includes(x)))]
    : [];
  const curves = Array.isArray(r.tlsCurvePreferences)
    ? [...new Set(r.tlsCurvePreferences.map(String).filter((x) => (GLOBAL_CURVE_OPTIONS as readonly string[]).includes(x)))]
    : [];
  const congestion = String(r.sockoptTcpCongestion ?? "").trim().toLowerCase();
  return {
    sniffingMode: r.sniffingMode === "on" || r.sniffingMode === "off" ? r.sniffingMode : "auto",
    sniffingDest: dest.length ? dest : [...d.sniffingDest],
    sniffingMetadataOnly: r.sniffingMetadataOnly === true,
    sniffingRouteOnly: r.sniffingRouteOnly === true,
    sniffingDomainsExcluded: cleanRules(r.sniffingDomainsExcluded, (t) => DOMAIN_RULE_RE.test(t) || REGEXP_RULE_RE.test(t)),
    sniffingIpsExcluded: cleanRules(r.sniffingIpsExcluded, (t) => /^[0-9a-fA-F:./]+$/.test(t)),
    vlessVision: r.vlessVision !== false,
    vlessDisableFlow: r.vlessDisableFlow === true,
    vlessTestseed: cleanTestseed(r.vlessTestseed),
    tlsMinVersion: minVersion,
    tlsMaxVersion: minVersion === "1.3" ? "1.3" : maxVersion,
    tlsCipherSuites: typeof r.tlsCipherSuites === "string" && r.tlsCipherSuites.trim().length <= 2048 && !hasControlChars(r.tlsCipherSuites)
      ? r.tlsCipherSuites.trim() : "",
    tlsCurvePreferences: curves,
    tlsSessionResumption: r.tlsSessionResumption === true,
    tlsRejectUnknownSni: r.tlsRejectUnknownSni === true,
    tlsMasterKeyLog: masterKeyLog(r.tlsMasterKeyLog),
    tlsDisableSystemRoot: r.tlsDisableSystemRoot === true,
    tlsCertificatePin: pins,
    realityMasterKeyLog: masterKeyLog(r.realityMasterKeyLog),
    realityFallbackUpload: cleanTrafficShape(r.realityFallbackUpload),
    realityFallbackDownload: cleanTrafficShape(r.realityFallbackDownload),
    sockoptTcpFastOpen: r.sockoptTcpFastOpen !== false,
    sockoptTcpNoDelay: r.sockoptTcpNoDelay !== false,
    sockoptTcpMptcp: r.sockoptTcpMptcp === true,
    sockoptTcpCongestion: CONGESTION_RE.test(congestion) ? congestion : d.sockoptTcpCongestion,
    sockoptTcpKeepAliveIdle: intOrNull(r.sockoptTcpKeepAliveIdle, -1, 86400) ?? d.sockoptTcpKeepAliveIdle,
    sockoptTcpKeepAliveInterval: intOrNull(r.sockoptTcpKeepAliveInterval, -1, 86400) ?? d.sockoptTcpKeepAliveInterval,
    sockoptTcpUserTimeout: intOrNull(r.sockoptTcpUserTimeout, 0, 3_600_000),
    sockoptTcpWindowClamp: intOrNull(r.sockoptTcpWindowClamp, 0, 1_048_576),
    sockoptTcpMaxSeg: intOrNull(r.sockoptTcpMaxSeg, 536, 8960),
    sockoptMark: intOrNull(r.sockoptMark, 0, 2_147_483_647),
    sockoptTproxy: r.sockoptTproxy === "redirect" || r.sockoptTproxy === "tproxy" ? r.sockoptTproxy : "off",
    sockoptCustom: cleanCustomSockopt(r.sockoptCustom),
    fingerprint: (GLOBAL_FINGERPRINTS as readonly string[]).includes(String(r.fingerprint ?? "")) ? String(r.fingerprint) : d.fingerprint,
  };
}

// Browser-side mirror of the panel KV value. Link/subscription builders are
// synchronous, so they read the cached copy; the `/protocols` card refreshes
// it after load/save and this module hydrates it at boot like the other
// panel stores. Flow-bearing links must agree with the node generator, which
// suppresses Vision when `vlessDisableFlow` is set.
const LOCAL_GLOBAL_XRAY_KEY = "grvpn.globalXray.v1";

export function getCachedGlobalXraySettings(): GlobalXraySettings | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(LOCAL_GLOBAL_XRAY_KEY);
    return raw ? cleanGlobalXraySettings(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function setCachedGlobalXraySettings(next: GlobalXraySettings | null) {
  if (typeof localStorage === "undefined") return;
  try {
    if (next) localStorage.setItem(LOCAL_GLOBAL_XRAY_KEY, JSON.stringify(next));
    else localStorage.removeItem(LOCAL_GLOBAL_XRAY_KEY);
  } catch {
    return;
  }
}

let globalXrayHydration: Promise<void> | undefined;

export function hydrateGlobalXraySettings(force = false) {
  if (typeof window === "undefined") return Promise.resolve();
  if (globalXrayHydration && !force) return globalXrayHydration;
  globalXrayHydration = (async () => {
    try {
      const { kvGet } = await import("./panel-kv");
      const raw = await kvGet<unknown>(GLOBAL_XRAY_SETTINGS_KEY);
      setCachedGlobalXraySettings(raw ? cleanGlobalXraySettings(raw) : null);
    } catch {
      return;
    }
  })().finally(() => { globalXrayHydration = undefined; });
  return globalXrayHydration;
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  void hydrateGlobalXraySettings();
  window.addEventListener("focus", () => void hydrateGlobalXraySettings(true));
  window.addEventListener("pageshow", () => void hydrateGlobalXraySettings(true));
}
