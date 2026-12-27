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
      if (path.endsWith(".finalmask") && object(value)) valid(Array.isArray(value.tcp));
      if (path.endsWith(".finalmask.tcp.0") && object(value)) valid(object(value.settings) && typeof value.type === "string");
      if (path.includes(".finalmask.") && path.endsWith(".settings") && object(value)) {
        if (path.includes(".shared.")) {
          valid(typeof value.password === "string" && value.password.length >= 12);
          valid(Number(value.paddingMin ?? 0) <= Number(value.paddingMax ?? 0));
        } else valid(typeof value.packets === "string" && rangeBounds(value.length).length > 0);
      }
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
