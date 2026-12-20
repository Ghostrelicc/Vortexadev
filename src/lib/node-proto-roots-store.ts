import { GLOBAL_CONFIG_SCOPE } from "./node-configs";
import { listNodeHosts } from "./node-host-entries-store";
import { changedTransportPaths, mergeTransportOverrides, type TransportObjects } from "./xray-transport-options";
import { BUILTIN_LISTENER_KEY, builtinListenerSlot, type BuiltinListenerTransport } from "./builtin-listeners";
// Per-protocol / per-slot TLS domain overrides for a node.
//
// Three levels of specificity, most specific wins:
//   1. slot     — protocol + transport + security (e.g. vless|ws|tls)
//   2. protocol — every transport of that protocol (e.g. all VMess)
//   3. fallback — the node's root VPN domain
//
// Whatever ends up in the TLS slots is exactly the SAN list the node must
// serve certificates for, which `listTlsDomains()` exposes so the panel can
// ask the node's agent to (re)issue certs for all of them.

export type Proto = "vless" | "vmess" | "trojan" | "ssh";
export type Transport = "tcp" | "ws" | "xhttp" | "httpupgrade" | "grpc" | "reality-tcp" | "reality-xhttp";
export type Sec = "tls" | "ntls";

export type ProtoRoots = Partial<Record<Proto, string>>;
/** key = `${proto}|${transport}|${sec}` */
export type SlotRoots = Record<string, string>;

const KEY = "grvpn.nodeProtoRoots.v1";
const SLOT_KEY = "grvpn.nodeSlotDomains.v1";
const SLOT_OPTS_KEY = "grvpn.nodeSlotOpts.v1";
// Server-backed so per-protocol root overrides and TLS slot domains (i.e. the
// node's SAN list) survive a reload, a node update and a different admin
// browser. While these lived only in localStorage, anything that cleared or
// changed the browser looked exactly like "the node update wiped my config".
const KV_KEY = "nodeProtoRoots.v1";
const KV_SLOT_KEY = "nodeSlotDomains.v1";
const KV_SLOT_OPTS_KEY = BUILTIN_LISTENER_KEY;

/** xHTTP is configured per mode; every other transport has a single slot. */
export type XhttpSlotMode = "auto" | "packet-up" | "stream-up" | "stream-one";
export const XHTTP_SLOT_MODES: XhttpSlotMode[] = ["auto", "packet-up", "stream-up", "stream-one"];

/** TLS knobs that belong to one generated config, not to the address. */
export interface SlotOpts {
  sni?: string;
  host?: string;
  allowInsecure?: boolean;
  fingerprint?: string;
  alpn?: string;
  vmessCipher?: string;
  clientOptions?: TransportObjects;
  listener?: Record<string, number>;
}
type SlotOptsMap = Record<string, SlotOpts>;

type Store = Record<string, ProtoRoots>;
type SlotStore = Record<string, SlotRoots>;
type SlotOptsStore = Record<string, SlotOptsMap>;

function readRaw<T>(key: string): Record<string, T> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Record<string, T>) : {};
  } catch { return {}; }
}
function writeRaw(key: string, kvKey: string, s: unknown) {
  try { localStorage.setItem(key, JSON.stringify(s)); } catch {}
  if (typeof window !== "undefined") {
    void import("./panel-kv").then(({ kvPut }) => { void kvPut(kvKey, s); }).catch(() => {});
  }
}

let hydrated = false;
function hydrate() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  void (async () => {
    try {
      const { kvGet, kvPut } = await import("./panel-kv");
      for (const [key, kvKey] of [
        [KEY, KV_KEY],
        [SLOT_KEY, KV_SLOT_KEY],
        [SLOT_OPTS_KEY, KV_SLOT_OPTS_KEY],
      ] as const) {
        const remote = await kvGet<Record<string, unknown>>(kvKey);
        if (remote && typeof remote === "object" && Object.keys(remote).length) {
          try { window.localStorage.setItem(key, JSON.stringify(remote)); } catch { /* quota */ }
        } else {
          const local = window.localStorage.getItem(key);
          if (local) void kvPut(kvKey, JSON.parse(local));
        }
      }
      window.dispatchEvent(new Event("grvpn:node-proto-roots"));
    } catch { /* preview / unauth — keep the local snapshot */ }
  })();
}
if (typeof window !== "undefined") hydrate();

const read = (): Store => readRaw<ProtoRoots>(KEY);
const write = (s: Store) => writeRaw(KEY, KV_KEY, s);
const readSlots = (): SlotStore => readRaw<SlotRoots>(SLOT_KEY);
const writeSlots = (s: SlotStore) => writeRaw(SLOT_KEY, KV_SLOT_KEY, s);
const readSlotOpts = (): SlotOptsStore => readRaw<SlotOptsMap>(SLOT_OPTS_KEY);
const writeSlotOpts = (s: SlotOptsStore) => writeRaw(SLOT_OPTS_KEY, KV_SLOT_OPTS_KEY, s);


export function slotKey(proto: Proto, transport: Transport, sec: Sec, mode?: string): string {
  const base = `${proto}|${transport}|${sec}`;
  return mode ? `${base}|${mode}` : base;
}

export function getProtoRoots(nodeId: string): ProtoRoots {
  return read()[nodeId] ?? {};
}
export function setProtoRoot(nodeId: string, proto: Proto, value: string) {
  const s = read();
  const cur = { ...(s[nodeId] ?? {}) };
  cur[proto] = value.trim();
  s[nodeId] = cur;
  write(s);
}
export function resolveRoot(nodeId: string, proto: Proto, fallback: string): string {
  const v = (getProtoRoots(nodeId)[proto] ?? "").trim();
  return v || fallback;
}

export function getSlotDomains(nodeId: string): SlotRoots {
  const all = readSlots();
  return { ...all[GLOBAL_CONFIG_SCOPE], ...all[nodeId] };
}
export function setSlotDomain(
  nodeId: string, proto: Proto, transport: Transport, sec: Sec, value: string, mode?: string,
) {
  const s = readSlots();
  const cur = { ...(s[nodeId] ?? {}) };
  const k = slotKey(proto, transport, sec, mode);
  const v = value.trim();
  if (v) cur[k] = v; else delete cur[k];
  s[nodeId] = cur;
  writeSlots(s);
}
export function getSlotDomain(
  nodeId: string, proto: Proto, transport: Transport, sec: Sec, mode?: string,
): string {
  const all = readSlots();
  const baseKey = slotKey(proto, transport, sec);
  const modeKey = mode ? slotKey(proto, transport, sec, mode) : baseKey;
  return (all[nodeId]?.[modeKey] || all[nodeId]?.[baseKey] || all[GLOBAL_CONFIG_SCOPE]?.[modeKey] || all[GLOBAL_CONFIG_SCOPE]?.[baseKey] || "").trim();
}

/* --------------------------- per-slot TLS options ------------------------ */

export function getSlotOptsMap(nodeId: string): SlotOptsMap {
  const all = readSlotOpts();
  const defaults = all[GLOBAL_CONFIG_SCOPE] ?? {};
  const own = all[nodeId] ?? {};
  return Object.fromEntries([...new Set([...Object.keys(defaults), ...Object.keys(own)])].map((key) => [key, { ...defaults[key], ...own[key] }]));
}

/** Most specific TLS options for a slot: mode-scoped first, then the transport. */
export function getSlotOpts(
  nodeId: string, proto: Proto, transport: Transport, sec: Sec, mode?: string,
): SlotOpts {
  const all = readSlotOpts();
  const baseKey = slotKey(proto, transport, sec);
  const modeKey = mode ? slotKey(proto, transport, sec, mode) : baseKey;
  return [all[GLOBAL_CONFIG_SCOPE]?.[baseKey], all[GLOBAL_CONFIG_SCOPE]?.[modeKey],
    all[nodeId]?.[baseKey], all[nodeId]?.[modeKey]].reduce<SlotOpts>((current, next) => {
    if (!next?.clientOptions) return { ...current, ...next };
    return { ...current, ...next, clientOptions: mergeTransportOverrides(
      current.clientOptions, next.clientOptions, changedTransportPaths({}, next.clientOptions),
    ) };
  }, {});
}

/** Raw (non-inherited) options stored for exactly this slot. */
export function getOwnSlotOpts(
  nodeId: string, proto: Proto, transport: Transport, sec: Sec, mode?: string,
): SlotOpts {
  return readSlotOpts()[nodeId]?.[slotKey(proto, transport, sec, mode)] ?? {};
}


export function setSlotOpts(
  nodeId: string, proto: Proto, transport: Transport, sec: Sec, opts: SlotOpts, mode?: string,
) {
  const s = readSlotOpts();
  const cur = { ...(s[nodeId] ?? {}) };
  const k = slotKey(proto, transport, sec, mode);
  const clean: SlotOpts = { ...cur[k] };
  delete clean.sni;
  delete clean.host;
  delete clean.allowInsecure;
  if (opts.sni?.trim()) clean.sni = opts.sni.trim();
  if (opts.host?.trim()) clean.host = opts.host.trim();
  if (opts.allowInsecure) clean.allowInsecure = true;
  if (Object.keys(clean).length) cur[k] = clean; else delete cur[k];
  s[nodeId] = cur;
  writeSlotOpts(s);
}

/** Most specific domain for a protocol/transport/security combination. */
export function resolveSlotDomain(
  nodeId: string, proto: Proto, transport: Transport, sec: Sec, fallback: string, mode?: string,
): string {
  return getSlotDomain(nodeId, proto, transport, sec, mode) || resolveRoot(nodeId, proto, fallback);
}

/**
 * Every unique hostname this node must terminate TLS for: the root domain,
 * each per-protocol root, and each TLS slot override. NTLS slots are skipped
 * (no certificate needed) unless the same host is also used with TLS.
 */
export function listTlsDomains(nodeId: string, rootDomain: string): string[] {
  const out = new Set<string>();
  const add = (v?: string) => {
    const d = (v ?? "").trim().toLowerCase();
    if (d && !/^\d+\.\d+\.\d+\.\d+$/.test(d) && d.includes(".")) out.add(d);
  };
  add(rootDomain);
  const roots = getProtoRoots(nodeId);
  (Object.keys(roots) as Proto[]).forEach((p) => add(roots[p]));
  const slots = getSlotDomains(nodeId);
  Object.entries(slots).forEach(([k, v]) => { if (k.split("|")[2] === "tls") add(v); });
  // Explicit per-slot SNIs must also be covered by the certificate.
  const opts = getSlotOptsMap(nodeId);
  Object.entries(opts).forEach(([k, v]) => { if (k.split("|")[2] === "tls") add(v.sni); });
  const root = (rootDomain ?? "").trim().toLowerCase();
  for (const h of listNodeHosts(nodeId)) {
    const a = h.address.trim().toLowerCase();
    if (h.tls) add(a);
    else if (a !== root) out.delete(a);
  }
  return [...out];
}

export function ownSlotDomain(nodeId: string, proto: Proto, transport: Transport, sec: Sec): string {
  return readSlots()[nodeId]?.[slotKey(proto, transport, sec)] ?? "";
}

export function ownBuiltinListener(nodeId: string, proto: Proto, transport: BuiltinListenerTransport): Record<string, number> {
  return readSlotOpts()[nodeId]?.[builtinListenerSlot(proto, transport)]?.listener ?? {};
}

export async function saveBuiltinSlot(nodeId: string, proto: Proto, transport: Transport, sec: Sec, address: string, options: SlotOpts, listener?: Record<string, number>): Promise<boolean> {
  const { kvPatch } = await import("./panel-kv");
  const key = slotKey(proto, transport, sec);
  const opts = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined && value !== ""));
  const listenerPatch = listener && (transport === "ws" || transport === "xhttp")
    ? { [builtinListenerSlot(proto, transport)]: Object.keys(listener).length ? { listener } : null } : {};
  const results = await Promise.all([
    kvPatch(KV_SLOT_KEY, { [nodeId]: { [key]: address.trim() || null } }),
    kvPatch(KV_SLOT_OPTS_KEY, { [nodeId]: { [key]: Object.keys(opts).length ? opts : null, ...listenerPatch } }),
  ]);
  try {
    if (results[0]) localStorage.setItem(SLOT_KEY, JSON.stringify(results[0]));
    if (results[1]) localStorage.setItem(SLOT_OPTS_KEY, JSON.stringify(results[1]));
    window.dispatchEvent(new Event("grvpn:node-proto-roots"));
  } catch {}
  return results.every(Boolean);
}
