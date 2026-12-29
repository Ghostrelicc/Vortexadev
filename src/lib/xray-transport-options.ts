import schema from "../../node/agent/xray_transport_options.json";
import type { ConfigTransport } from "./node-configs";

type ObjectValue = Record<string, unknown>;
type Rules = Record<string, unknown[]>;
type TransportSchema = { settings: string; shared: Rules; inbound: Rules; outbound: Rules };
export type TransportObjects = Partial<Record<"shared" | "inbound" | "outbound", ObjectValue>>;
export type ManagedFallback = { profile?: string; port?: number; name?: string; alpn?: string; path?: string };
const { common, ...transports } = schema;
function includeCommon(definition: TransportSchema): TransportSchema {
  return {
    ...definition,
    shared: { ...common.shared, ...definition.shared },
    inbound: { ...common.inbound, ...definition.inbound },
    outbound: { ...common.outbound, ...definition.outbound },
  };
}
export const transportSchema: Record<ConfigTransport, TransportSchema> = {
  tcp: includeCommon(transports.tcp),
  ws: includeCommon(transports.ws),
  httpupgrade: includeCommon(transports.httpupgrade),
  grpc: includeCommon(transports.grpc),
  xhttp: includeCommon(transports.xhttp),
};
export const transportObjectLimit = 6000;

const object = (value: unknown): value is ObjectValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const safePath = /^(?:shared|inbound|outbound)(?:\.(?!(?:__proto__|prototype|constructor)(?:\.|$))[A-Za-z0-9_/-]+){1,8}$/;

export function transportOverridePaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((path): path is string => typeof path === "string" && path.length <= 192 && safePath.test(path)))].slice(0, 256);
}

export function changedTransportPaths(before: TransportObjects = {}, after: TransportObjects = {}): string[] {
  function compare(left: unknown, right: unknown, path: string): string[] {
    if (!path.endsWith(".headers") && (object(left) || object(right))) {
      const a = object(left) ? left : {};
      const b = object(right) ? right : {};
      return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
        compare(a[key], b[key], path ? path + "." + key : key));
    }
    return JSON.stringify(left) === JSON.stringify(right) ? [] : [path];
  }
  return transportOverridePaths(compare(before, after, ""));
}


export function mergeTransportOverrides(base: TransportObjects = {}, local: TransportObjects = {}, overrides: string[]): TransportObjects {
  const result = structuredClone(base);
  for (const path of transportOverridePaths(overrides)) {
    const steps = path.split(".");
    const leaf = steps.pop()!;
    let source: unknown = local;
    let output: ObjectValue = result;
    for (const step of steps) {
      source = object(source) && Object.hasOwn(source, step) ? source[step] : undefined;
      const next = output[step];
      if (object(next)) output = next;
      else {
        const branch = {};
        output[step] = branch;
        output = branch;
      }
    }
    if (object(source) && Object.hasOwn(source, leaf)) output[leaf] = structuredClone(source[leaf]);
    else delete output[leaf];
  }
  function removeEmpty(value: ObjectValue) {
    for (const [key, child] of Object.entries(value)) {
      if (!object(child)) continue;
      removeEmpty(child);
      if (!Object.keys(child).length) delete value[key];
    }
  }
  removeEmpty(result);
  return result;
}
const token = /^[A-Za-z0-9!#$%&'*+.^_\x60|~-]+$/;
const reservedHeader = /^(?:authorization|cookie|set-cookie|connection|content-length|transfer-encoding|upgrade|proxy-.+|x-forwarded-.+|forwarded|sec-websocket-.+|__proto__|constructor|prototype)$/i;

function hasControlChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && !hasControlChars(value);
}

function rangeBounds(value: unknown): number[] {
  if (typeof value === "number") return [value];
  if (typeof value === "string" && /^\d{1,9}(?:-\d{1,9})?$/.test(value)) return value.split("-").map(Number);
  return [];
}

const FINALMASK_TCP_TYPES = new Set(["fragment", "sudoku", "header-custom", "xmc", "filter", "proxy-protocol"]);
const FINALMASK_UDP_TYPES = new Set(["salamander", "mkcp-legacy", "header-custom", "xdns", "xicmp", "noise", "sudoku", "realm", "udphop", "filter", "turn"]);
const SUDOKU_ASCII = /^(?:prefer[_-])?ascii$/i;
const MASK_FINGERPRINTS = [
  "chrome", "firefox", "safari", "ios", "android", "edge", "360", "qq",
  "random", "randomized", "randomizednoalpn", "unsafe",
  "hellofirefox_148", "hellochrome_131", "hellochrome_133", "hellochrome_155", "hellosafari_26_3",
];
const MASK_ALPN = ["h3", "h2", "http/1.1"];

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function fragmentPackets(value: unknown): boolean {
  const text = String(value ?? "").trim();
  if (!text || text === "tlshello") return true;
  if (!/^\d+(?:-\d+)?$/.test(text)) return false;
  return Math.min(...text.split("-").map(Number)) > 0;
}

function fragmentRanges(value: unknown, allowZeroMin: boolean): boolean {
  if (!Array.isArray(value) || value.length > 128) return false;
  return value.every((entry, index) => {
    if (typeof entry !== "string") return false;
    const text = entry.trim();
    const match = /^(\d{1,9})(?:-(\d{1,9}))?$/.exec(text);
    if (!match) return false;
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    if (to > 65535) return false;
    return allowZeroMin || index < value.length - 1 || from > 0;
  });
}

function validMask(value: unknown, layer: "tcp" | "udp"): boolean {
  if (!object(value) || typeof value.type !== "string") return false;
  const types = layer === "tcp" ? FINALMASK_TCP_TYPES : FINALMASK_UDP_TYPES;
  if (!types.has(value.type)) return false;
  if (value.settings === undefined) return true;
  if (!object(value.settings)) return false;
  const s = value.settings;
  if (value.type === "sudoku") {
    const password = String(s.password ?? "");
    if (byteLength(password) < 12 || byteLength(password) > 128) return false;
    if (s.ascii !== undefined && s.ascii !== "" && !SUDOKU_ASCII.test(String(s.ascii))) return false;
    return Number(s.paddingMin ?? 0) <= Number(s.paddingMax ?? 0);
  }
  if (layer === "tcp") {
    if (value.type === "fragment") {
      if (!fragmentPackets(s.packets)) return false;
      if (s.lengths !== undefined && !fragmentRanges(s.lengths, false)) return false;
      if (s.delays !== undefined && !fragmentRanges(s.delays, true)) return false;
    }
    return true;
  }
  if (value.type === "salamander") {
    const password = String(s.password ?? "");
    return byteLength(password) >= 4 && byteLength(password) <= 256;
  }
  if (value.type === "noise") {
    if (s.noise !== undefined && !Array.isArray(s.noise)) return false;
    if (s.reset !== undefined) {
      const reset = typeof s.reset === "number" ? String(s.reset) : s.reset;
      if (typeof reset !== "string" || !/^\d{1,9}(?:-\d{1,9})?$/.test(reset.trim())) return false;
    }
    return true;
  }
  if (value.type === "udphop") {
    if (s.mode !== undefined && !["intervalRemote", "perConnRemote", "intervalLocal"].includes(String(s.mode))) return false;
    if (s.interval !== undefined && !rangeBounds(typeof s.interval === "number" ? String(s.interval) : s.interval).length) return false;
    return true;
  }
  if (value.type === "turn") {
    if (s.servers !== undefined && !Array.isArray(s.servers)) return false;
    if (s.timeout !== undefined && !(typeof s.timeout === "number" && s.timeout >= 500 && s.timeout <= 30000)) return false;
    if (s.lifetime !== undefined && !(typeof s.lifetime === "number" && s.lifetime >= 60 && s.lifetime <= 3600)) return false;
    return true;
  }
  if (value.type === "mkcp-legacy") {
    return s.header === undefined || ["", "dns", "dtls", "srtp", "utp", "wechat", "wireguard"].includes(String(s.header));
  }
  return true;
}

function validFinalmask(value: unknown): boolean {
  if (!object(value)) return false;
  const tcp = value.tcp;
  const udp = value.udp;
  if (tcp !== undefined && !(Array.isArray(tcp) && tcp.length <= 16 && tcp.every((mask) => validMask(mask, "tcp")))) return false;
  if (udp !== undefined && !(Array.isArray(udp) && udp.length <= 16 && udp.every((mask) => validMask(mask, "udp")))) return false;
  if (value.quicParams !== undefined) {
    const q = value.quicParams;
    if (!object(q)) return false;
    if (q.congestion !== undefined && !["", "reno", "bbr", "brutal", "force-brutal"].includes(String(q.congestion))) return false;
    if (q.bbrProfile !== undefined && !["", "conservative", "standard", "aggressive"].includes(String(q.bbrProfile))) return false;
    for (const key of ["brutalUp", "brutalDown"]) {
      if (q[key] !== undefined && typeof q[key] !== "string") return false;
    }
    for (const key of ["debug", "brutalDisableLossCompensation", "disablePathMTUDiscovery", "disableChromeParrot", "disableGSO", "disableStatelessReset"]) {
      if (q[key] !== undefined && typeof q[key] !== "boolean") return false;
    }
    if (q.udpHop !== undefined) {
      if (!object(q.udpHop)) return false;
      if (q.udpHop.ports !== undefined && !rangeBounds(String(q.udpHop.ports)).length) return false;
      if (q.udpHop.interval !== undefined && !rangeBounds(String(q.udpHop.interval)).length) return false;
    }
    for (const key of ["initStreamReceiveWindow", "maxStreamReceiveWindow", "initConnectionReceiveWindow", "maxConnectionReceiveWindow", "maxIncomingStreams"]) {
      if (q[key] !== undefined && !(typeof q[key] === "number" && Number.isInteger(q[key]) && q[key] >= 0 && q[key] <= 2147483647)) return false;
    }
    if (q.maxIdleTimeout !== undefined && !(typeof q.maxIdleTimeout === "number" && (q.maxIdleTimeout === 0 || (q.maxIdleTimeout >= 4 && q.maxIdleTimeout <= 120)))) return false;
    if (q.keepAlivePeriod !== undefined && !(typeof q.keepAlivePeriod === "number" && (q.keepAlivePeriod === 0 || (q.keepAlivePeriod >= 2 && q.keepAlivePeriod <= 60)))) return false;
  }
  return true;
}

function validExternalProxy(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 8) return false;
  return value.every((entry) => {
    if (!object(entry) || typeof entry.dest !== "string" || !entry.dest.trim()) return false;
    if (entry.forceTls !== undefined && !["same", "tls", "none"].includes(String(entry.forceTls))) return false;
    if (entry.port !== undefined && !(typeof entry.port === "number" && Number.isInteger(entry.port) && entry.port >= 1 && entry.port <= 65535)) return false;
    if (entry.fingerprint !== undefined && !MASK_FINGERPRINTS.includes(String(entry.fingerprint))) return false;
    if (entry.alpn !== undefined && !(Array.isArray(entry.alpn) && entry.alpn.length <= 3 && entry.alpn.every((item) => MASK_ALPN.includes(String(item))))) return false;
    if (entry.pinnedPeerCertSha256 !== undefined && !(Array.isArray(entry.pinnedPeerCertSha256) && entry.pinnedPeerCertSha256.length <= 8 && entry.pinnedPeerCertSha256.every((item) => typeof item === "string"))) return false;
    if (entry.vlessRoute !== undefined && !rangeBounds(entry.vlessRoute).length) return false;
    if (entry.allowInsecure !== undefined && typeof entry.allowInsecure !== "boolean") return false;
    return true;
  });
}

function checkValue(value: unknown, rule: unknown[], path: string): void {
  const [kind, first, second] = rule;
  const valid = (condition: boolean) => {
    if (!condition) throw new Error("Invalid value for " + path);
  };
  const min = Number(first);
  const max = Number(second);
  switch (kind) {
    case "object":
      checkObject(value, first as Rules, path);
      if (path.endsWith(".inbound.reverseProxy") && object(value)) {
        valid(typeof value.listenPort === "number" && typeof value.targetPort === "number" &&
          typeof value.targetHost === "string" && !value.targetHost.includes(":"));
      }
      if (path.endsWith(".finalmask")) valid(validFinalmask(value));
      if (path.endsWith(".externalProxy")) valid(validExternalProxy(value));
      if (path.endsWith(".tlsSettings") && object(value) && value.minVersion === "1.3") {
        valid(value.maxVersion !== "1.2");
      }
      if (path.endsWith(".outbound.xmux") && object(value)) {
        valid(!(Math.max(...rangeBounds(value.maxConcurrency)) > 0 && Math.max(...rangeBounds(value.maxConnections)) > 0));
      }
      if (/\.inbound\.fallbacks\.\d+$/.test(path) && object(value))
        valid((typeof value.profile === "string") !== (typeof value.port === "number"));
      if (path.endsWith(".outbound.downloadSettings") && object(value)) {
        valid(typeof value.address === "string" && typeof value.port === "number" && value.network === "xhttp");
        valid(!value.tlsSettings || value.security === "tls");
      }
      if (path.endsWith(".shared.header") && object(value)) {
        valid(value.type === "http" || (value.type === "none" && !value.request && !value.response));
      }
      break;
    case "list":
      if (!Array.isArray(value) || !value.length || value.length > max) throw new Error("Invalid list for " + path);
      value.forEach((item, index) => checkValue(item, first as unknown[], path + "." + index));
      break;
    case "headers":
    case "rawHeaders":
      if (!object(value) || Object.keys(value).length > min) throw new Error("Invalid headers for " + path);
      for (const [key, header] of Object.entries(value)) {
        valid(token.test(key) && key.length <= 64 && !reservedHeader.test(key) && (kind === "rawHeaders" || key.toLowerCase() !== "host"));
        if (kind === "rawHeaders") checkValue(header, ["list", ["text", 256], 8], path + "." + key);
        else valid(boundedText(header, 256));
      }
      break;
    case "range": {
      const bounds = rangeBounds(value);
      valid(bounds.length > 0 && bounds.every((number) => Number.isInteger(number) && number >= min && number <= max) &&
        (bounds.length === 1 || bounds[0] <= bounds[1]));
      break;
    }
    case "int":
      valid(typeof value === "number" && Number.isInteger(value) && value >= min && value <= max);
      break;
    case "bool":
      valid(typeof value === "boolean");
      break;
    case "sockvalue":
      valid((typeof value === "number" && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647) || boundedText(value, 256));
      break;
    case "boolint":
      valid(typeof value === "boolean" || (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2147483647));
      break;
    case "json":
      valid(object(value));
      break;
    case "enum":
      valid(rule.slice(1).includes(value));
      break;
    case "token":
      valid(boundedText(value, min) && token.test(value) && !reservedHeader.test(value));
      break;
    case "profile":
      valid(boundedText(value, min) && /^[A-Za-z0-9_-]{4,64}$/.test(value));
      break;
    case "hostname":
      valid(boundedText(value, min) && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(value));
      break;
    case "authority":
      valid(boundedText(value, min) && /^[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(value));
      break;
    case "path":
      valid(boundedText(value, min) && /^\/[!-~]*$/.test(value) && !value.startsWith("//"));
      break;
    default:
      valid(boundedText(value, min));
  }
}

function checkObject(value: unknown, rules: Rules, path: string): void {
  if (!object(value)) throw new Error("Expected a JSON object for " + path);
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(rules, key)) throw new Error("Unsupported Xray setting " + path + "." + key);
    checkValue(item, rules[key], path + "." + key);
  }
}

export function parseTransportObjects(value: unknown, transport: ConfigTransport): TransportObjects {
  if (!object(value) || JSON.stringify(value).length > transportObjectLimit) throw new Error("Enter a JSON object of at most 6,000 characters");
  const definition = transportSchema[transport];
  checkObject(value, Object.fromEntries(["shared", "inbound", "outbound"].map((direction) =>
    [direction, ["object", definition[direction as keyof TransportObjects]]],
  )), "transport");
  return value as TransportObjects;
}

export function transportObjects(value: unknown, transport: ConfigTransport): TransportObjects {
  try {
    return parseTransportObjects(value, transport);
  } catch {
    return {};
  }
}
