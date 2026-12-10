// Per-node hosts. Every entry belongs to exactly ONE node — the store is
// keyed by nodeId so a change can never leak into another node's config.
//
// An entry is one address (domain or IP) that this node serves, optionally
// with TLS (and optionally covered by a wildcard certificate). Each entry can
// additionally override the address / SNI of individual generated config
// slots (protocol × transport × security).
//
// Mirrored to the panel KV like the other node-scoped stores so the config
// survives reloads, node updates and other admins' browsers.

export type HostProto = "vless" | "vmess" | "trojan";
export type HostTransport = "tcp" | "ws" | "xhttp" | "httpupgrade" | "grpc" | "reality-tcp" | "reality-xhttp";
export type HostSec = "tls" | "ntls";

export type ValidationState = "unknown" | "checking" | "valid" | "invalid";

export interface HostSlotOverride {
  /** Address clients dial for this slot. Empty = use the host address. */
  address?: string;
  /** TLS server name / Host header. Only meaningful for TLS slots. */
  sni?: string;
  /** Skip certificate validation for this TLS slot (allowInsecure=true). */
  allowInsecure?: boolean;
  /** Slot explicitly disabled for this host. */
  disabled?: boolean;
}

export interface NodeHostEntry {
  id: string;
  nodeId: string;
  address: string;
  label?: string;
  tls: boolean;
  /** TLS is covered by a wildcard certificate (*.example.com). */
  wildcard: boolean;
  /** Root of the wildcard cert, e.g. "example.com". */
  wildcardRoot?: string;
  /** Default SNI for TLS slots; blank = the address itself. */
  sni?: string;
  /** Free-form sorting tags, e.g. ["cdn", "bug"]. Stored without the '#'. */
  tags?: string[];
  /** Issued certificate (public chain only — never the private key). */
  cert?: { fullchain: string; domains: string[]; issuedAt: number; kind?: string };
  validation: {
    state: ValidationState;
    checkedAt?: number;
    detail?: string;
    resolvedIps?: string[];
  };
  /** key = `${proto}|${transport}|${sec}` */
  slots: Record<string, HostSlotOverride>;
  createdAt: number;
  updatedAt: number;
}

type Store = Record<string, NodeHostEntry[]>;

const KEY = "grvpn.nodeHostEntries.v1";
const KV_KEY = "nodeHostEntries.v1";

export function hostSlotKey(proto: string, transport: string, sec: string): string {
  return `${proto.toLowerCase()}|${transport.toLowerCase()}|${sec.toLowerCase()}`;
}

let hydrated = false;
function hydrate() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  void (async () => {
    try {
      const { kvGet, kvPut } = await import("./panel-kv");
      const remote = await kvGet<Store>(KV_KEY);
      if (remote && typeof remote === "object" && Object.keys(remote).length) {
        try { window.localStorage.setItem(KEY, JSON.stringify(remote)); } catch { /* quota */ }
      } else {
        const local = window.localStorage.getItem(KEY);
        if (local) void kvPut(KV_KEY, JSON.parse(local));
      }
    } catch { /* preview / unauth */ }
  })();
}
if (typeof window !== "undefined") hydrate();

function read(): Store {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Store = {};
    for (const [nodeId, rows] of Object.entries(v as Record<string, unknown>)) {
      if (!Array.isArray(rows)) continue;
      out[nodeId] = rows
        .filter((r): r is NodeHostEntry => !!r && typeof r === "object")
        .map((r) => normalize(nodeId, r));
    }
    return out;
  } catch { return {}; }
}

function normalize(nodeId: string, r: Partial<NodeHostEntry>): NodeHostEntry {
  return {
    id: String(r.id || newHostEntryId()),
    nodeId,
    address: String(r.address || "").trim(),
    label: r.label ? String(r.label) : undefined,
    tls: Boolean(r.tls),
    wildcard: Boolean(r.wildcard),
    wildcardRoot: r.wildcardRoot ? String(r.wildcardRoot).trim() : undefined,
    sni: r.sni ? String(r.sni).trim() : undefined,
    tags: Array.isArray(r.tags)
      ? [...new Set(r.tags.map((t) => String(t).trim().replace(/^#/, "").toLowerCase()).filter(Boolean))]
      : [],
    cert: r.cert && typeof r.cert === "object" ? r.cert : undefined,
    validation: r.validation && typeof r.validation === "object"
      ? { ...r.validation, state: (r.validation.state ?? "unknown") as ValidationState }
      : { state: "unknown" },
    slots: r.slots && typeof r.slots === "object" ? r.slots : {},
    createdAt: Number(r.createdAt || Date.now()),
    updatedAt: Number(r.updatedAt || Date.now()),
  };
}

function write(store: Store) {
  try { localStorage.setItem(KEY, JSON.stringify(store)); } catch { /* quota */ }
  if (typeof window !== "undefined") {
    void import("./panel-kv").then(({ kvPut }) => { void kvPut(KV_KEY, store); }).catch(() => {});
  }
}

export function newHostEntryId(): string {
  return "nh_" + Math.random().toString(36).slice(2, 8);
}

/** Hosts configured for ONE node. Never returns another node's entries. */
export function listNodeHosts(nodeId: string): NodeHostEntry[] {
  return (read()[nodeId] ?? []).slice().sort((a, b) => a.createdAt - b.createdAt);
}

export function getNodeHost(nodeId: string, id: string): NodeHostEntry | undefined {
  return listNodeHosts(nodeId).find((h) => h.id === id);
}

export function upsertNodeHost(nodeId: string, entry: Partial<NodeHostEntry> & { id?: string }): NodeHostEntry {
  const store = read();
  const rows = store[nodeId] ?? [];
  const idx = entry.id ? rows.findIndex((r) => r.id === entry.id) : -1;
  const base = idx >= 0 ? rows[idx] : normalize(nodeId, { id: newHostEntryId() });
  const next = normalize(nodeId, { ...base, ...entry, nodeId, updatedAt: Date.now() });
  if (idx >= 0) rows[idx] = next; else rows.push(next);
  store[nodeId] = rows;
  write(store);
  return next;
}

export function deleteNodeHost(nodeId: string, id: string) {
  const store = read();
  store[nodeId] = (store[nodeId] ?? []).filter((r) => r.id !== id);
  if (store[nodeId].length === 0) delete store[nodeId];
  write(store);
}

export function setNodeHostSlot(
  nodeId: string,
  hostId: string,
  slotKey: string,
  patch: HostSlotOverride,
) {
  const store = read();
  const rows = store[nodeId] ?? [];
  const row = rows.find((r) => r.id === hostId);
  if (!row) return;
  const clean: HostSlotOverride = {};
  if (patch.address?.trim()) clean.address = patch.address.trim();
  if (patch.sni?.trim()) clean.sni = patch.sni.trim();
  if (patch.allowInsecure) clean.allowInsecure = true;
  if (patch.disabled) clean.disabled = true;
  if (Object.keys(clean).length === 0) delete row.slots[slotKey];
  else row.slots[slotKey] = clean;
  row.updatedAt = Date.now();
  store[nodeId] = rows;
  write(store);
}

export function setNodeHostValidation(
  nodeId: string,
  hostId: string,
  validation: NodeHostEntry["validation"],
) {
  const store = read();
  const row = (store[nodeId] ?? []).find((r) => r.id === hostId);
  if (!row) return;
  row.validation = validation;
  row.updatedAt = Date.now();
  write(store);
}

/** Drop hosts of nodes that no longer exist. */
export function pruneNodeHosts(keepNodeIds: string[]) {
  const keep = new Set(keepNodeIds);
  const store = read();
  let changed = false;
  for (const nodeId of Object.keys(store)) {
    if (!keep.has(nodeId)) { delete store[nodeId]; changed = true; }
  }
  if (changed) write(store);
}

/**
 * Extra advertised addresses for one node + slot, contributed by that node's
 * own host entries only. TLS slots require a validated host; NTLS slots need
 * no TLS/SNI validation at all.
 */
export function nodeHostSeeds(
  nodeId: string,
  proto: string,
  transport: string,
  sec: HostSec,
): Array<{ addr: string; sni?: string; name: string; allowInsecure?: boolean }> {
  const key = hostSlotKey(proto, transport, sec);
  const out: Array<{ addr: string; sni?: string; name: string; allowInsecure?: boolean }> = [];
  for (const h of listNodeHosts(nodeId)) {
    const slot = h.slots[key];
    if (slot?.disabled) continue;
    if (sec === "tls" && !hostHasOwnCert(h)) continue;
    if (sec === "tls" && h.validation.state === "invalid") continue;
    const addr = (slot?.address || h.address || "").trim();
    if (!addr) continue;
    const sni = sec === "tls" ? (slot?.sni || addr).trim() : undefined;
    out.push({
      addr,
      sni,
      name: h.label?.trim() || addr,
      allowInsecure: sec === "tls" ? !!slot?.allowInsecure : undefined,
    });
  }
  return out;
}

export function hostHasOwnCert(h: Pick<NodeHostEntry, "tls" | "cert" | "validation">): boolean {
  return !!h.tls && (h.validation.state === "valid" || !!h.cert);
}

export function isNonTlsDomain(nodeId: string, domain: string, rootDomain = ""): boolean {
  const d = domain.trim().toLowerCase();
  if (!d || d === rootDomain.trim().toLowerCase()) return false;
  const h = listNodeHosts(nodeId).find((x) => x.address.trim().toLowerCase() === d);
  return !!h && !hostHasOwnCert(h);
}

export function tlsSafeDomain(nodeId: string, domain: string, rootDomain: string): string {
  return isNonTlsDomain(nodeId, domain, rootDomain) ? rootDomain : domain;
}

export type NodeDomainOption = { domain: string; tls: boolean; source: "root" | "host" | "san" };

export function nodeDomainOptions(nodeId: string, rootDomain: string, sanDomains: string[] = []): NodeDomainOption[] {
  const out = new Map<string, NodeDomainOption>();
  const add = (d: string, tls: boolean, source: NodeDomainOption["source"]) => {
    const v = d.trim().toLowerCase();
    if (!v || /^\d+\.\d+\.\d+\.\d+$/.test(v)) return;
    const prev = out.get(v);
    if (!prev || (!prev.tls && tls)) out.set(v, { domain: v, tls, source: prev?.source ?? source });
  };
  if (rootDomain) add(rootDomain, true, "root");
  for (const d of sanDomains) add(d, true, "san");
  for (const h of listNodeHosts(nodeId)) add(h.address, hostHasOwnCert(h), "host");
  return [...out.values()];
}

export type DomainUsage = { nodeId: string; where: string };

export function hostUsages(
  nodeId: string,
  domain: string,
  protoRoots: Record<string, string | undefined>,
  slotDomains: Record<string, string>,
): DomainUsage[] {
  const d = domain.trim().toLowerCase();
  if (!d) return [];
  const out: DomainUsage[] = [];
  for (const [proto, v] of Object.entries(protoRoots)) {
    if ((v ?? "").trim().toLowerCase() === d) out.push({ nodeId, where: `${proto.toUpperCase()} protocol host` });
  }
  for (const [k, v] of Object.entries(slotDomains)) {
    if ((v ?? "").trim().toLowerCase() === d) {
      const [proto, transport, sec, mode] = k.split("|");
      out.push({ nodeId, where: `${proto.toUpperCase()} · ${transport}${mode ? ` · ${mode}` : ""} · ${sec}` });
    }
  }
  return out;
}
