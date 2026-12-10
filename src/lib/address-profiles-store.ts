// Global address profiles — one default address configuration per
// (protocol, transport, optional xHTTP mode) combo (e.g. VLESS+WS,
// VMess+WS). Every node inherits the global profile for a combo unless the
// admin sets a per-node override for that node + combo.
//
// TLS is intentionally NOT part of this model: TLS/NTLS is a property of the
// protocol config (ports, security), not of the dial address. An address
// profile carries only the endpoint clients dial.
//
// Mirrored to the panel KV store like the other account/node scoped stores.

export type AddrProtocol = "vless" | "vmess" | "trojan";
export type AddrTransport = "tcp" | "ws" | "httpupgrade" | "xhttp" | "grpc" | "reality-tcp" | "reality-xhttp";
export type AddrXhttpMode = "auto" | "packet-up" | "stream-up" | "stream-one";

export interface AddressFields {
  host?: string;
}

export interface AddressProfile extends AddressFields {
  id: string;
  protocol: AddrProtocol;
  transport: AddrTransport;
  xhttpMode?: AddrXhttpMode;
  updatedAt: number;
}

/** nodeId -> comboKey -> override fields (only set keys are overridden). */
type NodeOverrides = Record<string, Record<string, AddressFields>>;

interface StoreShape {
  profiles: AddressProfile[];
  overrides: NodeOverrides;
}

const KEY = "grvpn.address-profiles.v1";
const KV_KEY = "addressProfiles.v1";

export function comboKey(protocol: string, transport: string, xhttpMode?: string): string {
  return `${protocol.toLowerCase()}::${transport.toLowerCase()}${transport.toLowerCase() === "xhttp" ? `::${xhttpMode || "auto"}` : ""}`;
}

function emptyStore(): StoreShape {
  return { profiles: [], overrides: {} };
}

function migrateLegacy(raw: unknown): StoreShape {
  // Tolerate pre-Stage-2 shapes: a bare array of profiles, or profiles that
  // carried a "security"/"tls" field which no longer means anything here.
  if (Array.isArray(raw)) {
    return {
      profiles: raw
        .filter((p) => p && typeof p === "object")
        .map((p: Record<string, unknown>) => sanitizeProfile(p))
        .filter((p): p is AddressProfile => !!p),
      overrides: {},
    };
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const profiles = Array.isArray(obj.profiles)
      ? (obj.profiles as Record<string, unknown>[])
          .map((p) => sanitizeProfile(p))
          .filter((p): p is AddressProfile => !!p)
      : [];
    const overridesRaw = obj.overrides && typeof obj.overrides === "object" ? (obj.overrides as NodeOverrides) : {};
    const overrides: NodeOverrides = {};
    for (const [nodeId, combos] of Object.entries(overridesRaw)) {
      if (!combos || typeof combos !== "object") continue;
      overrides[nodeId] = {};
      for (const [ck, fields] of Object.entries(combos as Record<string, unknown>)) {
        if (!fields || typeof fields !== "object") continue;
        overrides[nodeId][ck] = sanitizeFields(fields as Record<string, unknown>);
      }
    }
    return { profiles, overrides };
  }
  return emptyStore();
}

function sanitizeFields(p: Record<string, unknown>): AddressFields {
  const out: AddressFields = {};
  if (typeof p.host === "string" && p.host.trim()) out.host = p.host.trim();
  return out;
}

function sanitizeProfile(p: Record<string, unknown>): AddressProfile | null {
  const protocol = typeof p.protocol === "string" ? (p.protocol.toLowerCase() as AddrProtocol) : null;
  const transport = typeof p.transport === "string" ? (p.transport.toLowerCase() as AddrTransport) : null;
  if (!protocol || !transport) return null;
  if (!["vless", "vmess", "trojan"].includes(protocol)) return null;
  if (!["ws", "httpupgrade", "xhttp", "grpc", "reality-tcp", "reality-xhttp"].includes(transport)) return null;
  return {
    id: typeof p.id === "string" ? p.id : newProfileId(),
    protocol,
    transport,
    xhttpMode: transport === "xhttp" && typeof p.xhttpMode === "string"
      ? p.xhttpMode as AddrXhttpMode
      : transport === "xhttp" ? "auto" : undefined,
    updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : Date.now(),
    ...sanitizeFields(p),
  };
}

let hydrated = false;
function hydrate() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  void (async () => {
    try {
      const { kvGet, kvPut } = await import("./panel-kv");
      const remote = await kvGet<StoreShape>(KV_KEY);
      if (remote && typeof remote === "object" && (remote.profiles?.length || Object.keys(remote.overrides ?? {}).length)) {
        try { window.localStorage.setItem(KEY, JSON.stringify(remote)); } catch { /* quota */ }
      } else {
        const local = window.localStorage.getItem(KEY);
        if (local) void kvPut(KV_KEY, JSON.parse(local));
      }
    } catch { /* preview / unauth */ }
  })();
}
if (typeof window !== "undefined") hydrate();

function read(): StoreShape {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(KEY) : null;
    if (!raw) return emptyStore();
    return migrateLegacy(JSON.parse(raw));
  } catch { return emptyStore(); }
}
function write(v: StoreShape) {
  try { window.localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* quota */ }
  if (typeof window !== "undefined") {
    void import("./panel-kv").then(({ kvPut }) => { void kvPut(KV_KEY, v); }).catch(() => {});
  }
}

export function newProfileId(): string {
  return "ap_" + Math.random().toString(36).slice(2, 8);
}

export function listAddressProfiles(): AddressProfile[] {
  return read().profiles;
}

export function findAddressProfile(protocol: string, transport: string, xhttpMode?: string): AddressProfile | undefined {
  const ck = comboKey(protocol, transport, xhttpMode);
  return read().profiles.find((p) => comboKey(p.protocol, p.transport, p.xhttpMode) === ck);
}

export function getAddressProfile(protocol: string, transport: string, xhttpMode?: string): AddressFields {
  return findAddressProfile(protocol, transport, xhttpMode) ?? {};
}

export function upsertAddressProfile(protocol: AddrProtocol, transport: AddrTransport, fields: AddressFields, xhttpMode?: AddrXhttpMode) {
  const store = read();
  const ck = comboKey(protocol, transport, xhttpMode);
  const i = store.profiles.findIndex((p) => comboKey(p.protocol, p.transport, p.xhttpMode) === ck);
  const row: AddressProfile = {
    id: i >= 0 ? store.profiles[i].id : newProfileId(),
    protocol,
    transport,
    xhttpMode: transport === "xhttp" ? xhttpMode || "auto" : undefined,
    updatedAt: Date.now(),
    ...fields,
  };
  if (i >= 0) store.profiles[i] = row; else store.profiles.push(row);
  write(store);
  return row;
}

export function deleteAddressProfile(protocol: string, transport: string, xhttpMode?: string) {
  const store = read();
  const ck = comboKey(protocol, transport, xhttpMode);
  store.profiles = store.profiles.filter((p) => comboKey(p.protocol, p.transport, p.xhttpMode) !== ck);
  write(store);
}

/** Per-node override for one protocol+transport combo. Empty fields = clear that key. */
export function getNodeOverride(nodeId: string, protocol: string, transport: string, xhttpMode?: string): AddressFields {
  const ck = comboKey(protocol, transport, xhttpMode);
  return { ...(read().overrides[nodeId]?.[ck] ?? {}) };
}

export function setNodeOverride(nodeId: string, protocol: string, transport: string, fields: AddressFields, xhttpMode?: string) {
  const store = read();
  const ck = comboKey(protocol, transport, xhttpMode);
  const clean = sanitizeFields(fields as Record<string, unknown>);
  if (!store.overrides[nodeId]) store.overrides[nodeId] = {};
  if (Object.keys(clean).length === 0) {
    delete store.overrides[nodeId][ck];
    if (Object.keys(store.overrides[nodeId]).length === 0) delete store.overrides[nodeId];
  } else {
    store.overrides[nodeId][ck] = clean;
  }
  write(store);
}

export function clearNodeOverride(nodeId: string, protocol: string, transport: string, xhttpMode?: string) {
  setNodeOverride(nodeId, protocol, transport, {}, xhttpMode);
}

/** Drop overrides for nodes that no longer exist. */
export function pruneAddressOverrides(keepNodeIds: string[]) {
  const keep = new Set(keepNodeIds);
  const store = read();
  let changed = false;
  for (const nodeId of Object.keys(store.overrides)) {
    if (!keep.has(nodeId)) { delete store.overrides[nodeId]; changed = true; }
  }
  if (changed) write(store);
}

/**
 * Effective address for a node + protocol + transport: per-node override
 * fields win field-by-field over the global profile, and any field still
 * missing falls back to `fallback` (typically the node's own domain/IP).
 */
export function resolveAddress(
  nodeId: string,
  protocol: string,
  transport: string,
  fallback: AddressFields = {},
  xhttpMode?: string,
): AddressFields {
  const global = getAddressProfile(protocol, transport, xhttpMode) ?? {};
  const override = getNodeOverride(nodeId, protocol, transport, xhttpMode);
  return {
    host: override.host ?? global.host ?? fallback.host,
  };
}

export const ADDR_PROTOCOLS: AddrProtocol[] = ["vless", "vmess", "trojan"];
export const ADDR_TRANSPORTS: AddrTransport[] = ["tcp", "ws", "httpupgrade", "xhttp", "grpc", "reality-tcp", "reality-xhttp"];
export const ADDR_XHTTP_MODES: AddrXhttpMode[] = ["auto", "packet-up", "stream-up", "stream-one"];
