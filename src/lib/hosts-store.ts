// Named "hosts" — external addresses (root domain, CDN endpoint, plain IP)
// that get assigned per node so a node can serve the same protocol under
// different addresses depending on which host a client resolved through.
// Each host has a default address plus an optional per-node override.

export interface HostRow {
  id: string;
  name: string;
  address: string;                                       // fallback address (host-wide)
  nodeIds?: string[];                                    // empty/undefined = all nodes
  accountIds?: string[];                                 // empty/undefined = all users
  protocols?: string[];                                  // empty/undefined = all protocols
  transports?: string[];                                 // empty/undefined = all transports
  isDefault?: boolean;
  perNode: Record<string, string>;                       // nodeId -> node-level override ("" = use fallback)
  perSlot: Record<string, Record<string, string>>;       // nodeId -> slotKey -> address ("" = use node/fallback)
  createdAt: number;
}

// slotKey format:
//   xray:  "<vless|vmess|trojan>::<tcp|ws|xhttp|httpupgrade|grpc>::<tls|ntls>"
//   ssh:   "ssh::<tls|ntls>"
export function makeSlotKey(protocol: string, transport: string, mode: string) {
  return `${protocol.toLowerCase()}::${transport}::${mode}`;
}

const KEY = "grvpn.hosts.v1";

function read(): HostRow[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return (arr as HostRow[]).map((h) => ({
      ...h,
      nodeIds: Array.isArray(h.nodeIds) ? h.nodeIds : [],
      accountIds: Array.isArray(h.accountIds) ? h.accountIds : [],
      protocols: Array.isArray(h.protocols) ? h.protocols : [],
      transports: Array.isArray(h.transports) ? h.transports : [],
      perNode: h.perNode && typeof h.perNode === "object" ? h.perNode : {},
      perSlot: h.perSlot && typeof h.perSlot === "object" ? h.perSlot : {},
    }));
  } catch { return []; }
}

function readLegacyAliases(): HostRow[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem("grvpn.address-aliases.v1");
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .map((a: any): HostRow | null => {
        const address = String(a?.address ?? "").trim();
        if (!address) return null;
        const nodeIds: string[] = Array.isArray(a.nodeIds) ? a.nodeIds.map(String) : [];
        return {
          id: `legacy_${String(a.id ?? Math.random())}`,
          name: String(a.name || "Host"),
          address,
          nodeIds,
          accountIds: Array.isArray(a.accountIds) ? a.accountIds.map(String) : [],
          protocols: Array.isArray(a.protocols) ? a.protocols.map(String) : [],
          transports: Array.isArray(a.transports) ? a.transports.map(String) : [],
          isDefault: Boolean(a.isDefault),
          perNode: nodeIds.reduce((acc: Record<string, string>, nodeId: string) => {
            acc[nodeId] = address;
            return acc;
          }, {}),
          perSlot: {},
          createdAt: Number(a.createdAt || Date.now()),
        };
      })
      .filter((h): h is HostRow => Boolean(h));
  } catch { return []; }
}
function write(rows: HostRow[]) {
  try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch {}
}

export function listHosts(): HostRow[] {
  const rows = read().filter((row) => !(
    (row.id === "h_root" && row.address === "vpn.grvpn.me") ||
    (row.id === "h_cdncf" && row.address === "cdn-a.grvpn.me")
  ));
  const byId = new Map<string, HostRow>();
  for (const row of rows) byId.set(row.id, row);
  for (const row of readLegacyAliases()) if (!byId.has(row.id)) byId.set(row.id, row);
  return [...byId.values()];
}
export function saveHosts(rows: HostRow[]) { write(rows); }

export function upsertHost(row: HostRow) {
  const rows = listHosts();
  const idx = rows.findIndex((r) => r.id === row.id);
  if (idx >= 0) rows[idx] = row; else rows.push(row);
  write(rows);
  return rows;
}
export function deleteHost(id: string) {
  const rows = listHosts().filter((r) => r.id !== id);
  write(rows);
  return rows;
}
export function setHostAddress(id: string, address: string) {
  const rows = listHosts();
  const h = rows.find((r) => r.id === id);
  if (!h) return rows;
  h.address = address.trim();
  write(rows);
  return rows;
}
export function setHostAssignment(hostId: string, nodeId: string, address: string) {
  const rows = listHosts();
  const h = rows.find((r) => r.id === hostId);
  if (!h) return rows;
  const v = address.trim();
  if (v === "") delete h.perNode[nodeId]; else h.perNode[nodeId] = v;
  write(rows);
  return rows;
}
export function setHostSlot(hostId: string, nodeId: string, slotKey: string, address: string) {
  const rows = listHosts();
  const h = rows.find((r) => r.id === hostId);
  if (!h) return rows;
  const v = address.trim();
  const bucket = h.perSlot[nodeId] ?? {};
  if (v === "") delete bucket[slotKey]; else bucket[slotKey] = v;
  if (Object.keys(bucket).length === 0) delete h.perSlot[nodeId]; else h.perSlot[nodeId] = bucket;
  write(rows);
  return rows;
}
export function resolveHostFor(hostId: string, nodeId: string, slotKey?: string): string {
  const h = listHosts().find((r) => r.id === hostId);
  if (!h) return "";
  if (slotKey) {
    const slot = h.perSlot[nodeId]?.[slotKey];
    if (slot) return slot;
  }
  return h.perNode[nodeId] || h.address;
}

export function newHostId(): string {
  return "h_" + Math.random().toString(36).slice(2, 8);
}

/**
 * Every address that serves a given node, one entry per named host.
 * A host with no `nodeIds` serves every node; a per-node override wins over
 * the host-wide fallback. When nothing is configured the node's own address
 * (VPN domain / IP) is returned so callers always have something to show.
 */
export function hostsForNode(
  nodeId: string,
  fallback: string,
): Array<{ name: string; address: string }> {
  const out: Array<{ name: string; address: string }> = [];
  const seen = new Set<string>();
  for (const h of listHosts()) {
    const scoped = h.nodeIds && h.nodeIds.length > 0;
    if (scoped && !h.nodeIds!.includes(nodeId)) continue;
    const address = (h.perNode[nodeId] || h.address || "").trim();
    if (!address) continue;
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: h.name || "Host", address });
  }
  const fb = (fallback || "").trim();
  if (fb && !seen.has(fb.toLowerCase())) out.push({ name: "Node", address: fb });
  return out;
}
