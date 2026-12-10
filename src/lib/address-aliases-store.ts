// Connection addresses.
//
// Model (Stage 3):
//   • One GLOBAL address — used by every node, every protocol, every transport.
//   • Optional OVERRIDES — a named address scoped to a protocol / transport /
//     xHTTP mode and (optionally) to selected nodes or users. An override wins
//     over the global address for the slots it matches.
//   • If neither is set, the node's own VPN domain is used.
//
// TLS is NOT an address concern — certificates live on the node (Nodes →
// VPN domain). Nothing here reads or writes TLS state.

export interface AddressAlias {
  id: string;
  name: string;                 // short label — appended to config remark
  address: string;              // e.g. de2.example.com or 1.2.3.4
  nodeIds: string[];            // nodes this address serves (empty = all nodes)
  accountIds: string[];         // accounts allowed to see it (empty = all users)
  protocols?: string[];         // optional filter: vless / vmess / trojan
  transports?: string[];        // optional filter: ws / httpupgrade / xhttp / grpc / tcp
  xhttpModes?: string[];        // optional filter: auto / stream-up / stream-one / packet-up
  isDefault?: boolean;          // legacy auto-seeded per-node row (migrated away)
  createdAt: number;
}

const KEY = "grvpn.address-aliases.v1";
const GLOBAL_KEY = "grvpn.hosts.global-address.v1";

type LegacyFields = {
  security?: unknown; sec?: unknown; tls?: unknown;
  tlsConfirmed?: unknown; tlsCheckedAt?: unknown;
};

function read(): AddressAlias[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return (arr as Array<AddressAlias & LegacyFields>)
      .map((entry) => {
        // Drop legacy TLS-as-address fields on read — never persisted again.
        const {
          security: _security, sec: _sec, tls: _tls,
          tlsConfirmed: _tlsConfirmed, tlsCheckedAt: _tlsCheckedAt, ...a
        } = entry;
        void _security; void _sec; void _tls; void _tlsConfirmed; void _tlsCheckedAt;
        return {
          ...a,
          nodeIds: Array.isArray(a.nodeIds) ? a.nodeIds : [],
          accountIds: Array.isArray(a.accountIds) ? a.accountIds : [],
          protocols: Array.isArray(a.protocols) ? a.protocols : undefined,
          transports: Array.isArray(a.transports) ? a.transports : undefined,
          xhttpModes: Array.isArray(a.xhttpModes) ? a.xhttpModes : undefined,
        } as AddressAlias;
      })
      // Legacy per-node "default" rows are replaced by the global address.
      .filter((a) => !a.isDefault);
  } catch { return []; }
}

function write(rows: AddressAlias[]) {
  try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch { /* ignore */ }
}

export function listAliases(): AddressAlias[] { return read(); }
export function saveAliases(rows: AddressAlias[]) { write(rows); }

export function getGlobalAddress(): string {
  if (typeof localStorage === "undefined") return "";
  try { return localStorage.getItem(GLOBAL_KEY) || ""; } catch { return ""; }
}

export function setGlobalAddress(value: string) {
  try { localStorage.setItem(GLOBAL_KEY, value.trim()); } catch { /* ignore */ }
}

export function upsertAlias(row: AddressAlias) {
  const rows = read();
  const i = rows.findIndex((r) => r.id === row.id);
  if (i >= 0) rows[i] = row; else rows.push(row);
  write(rows);
  return rows;
}

export function deleteAlias(id: string) {
  const rows = read().filter((r) => r.id !== id);
  write(rows);
  return rows;
}

export function newAliasId(): string {
  return "al_" + Math.random().toString(36).slice(2, 8);
}

function matches(
  a: AddressAlias,
  nodeId: string,
  protocol?: string,
  transport?: string,
  xhttpMode?: string,
  accountId?: string,
): boolean {
  if (a.nodeIds.length > 0 && !a.nodeIds.includes(nodeId)) return false;
  if (accountId && a.accountIds.length > 0 && !a.accountIds.includes(accountId)) return false;
  if (protocol && a.protocols?.length && !a.protocols.includes(protocol)) return false;
  if (transport && a.transports?.length && !a.transports.includes(transport)) return false;
  if (xhttpMode && a.xhttpModes?.length && !a.xhttpModes.includes(xhttpMode)) return false;
  return true;
}

/** Overrides that apply for a given (account, node, protocol, transport, mode). */
export function aliasesFor(
  accountId: string,
  nodeId: string,
  protocol?: string,
  transport?: string,
  xhttpMode?: string,
): AddressAlias[] {
  return read().filter((a) => matches(a, nodeId, protocol, transport, xhttpMode, accountId));
}

/**
 * The address a slot actually uses:
 *   most specific override → global address → node fallback (VPN domain).
 */
export function resolveAddress(
  nodeId: string,
  fallback: string,
  protocol?: string,
  transport?: string,
  xhttpMode?: string,
): { address: string; source: "override" | "global" | "node"; name?: string } {
  const hits = read().filter((a) => matches(a, nodeId, protocol, transport, xhttpMode));
  if (hits.length) {
    const score = (a: AddressAlias) =>
      (a.protocols?.length ? 4 : 0) + (a.transports?.length ? 2 : 0) +
      (a.xhttpModes?.length ? 1 : 0) + (a.nodeIds.length ? 1 : 0);
    const best = [...hits].sort((x, y) => score(y) - score(x) || y.createdAt - x.createdAt)[0]!;
    if (best.address.trim()) return { address: best.address.trim(), source: "override", name: best.name };
  }
  const g = getGlobalAddress();
  if (g) return { address: g, source: "global" };
  return { address: fallback, source: "node" };
}
