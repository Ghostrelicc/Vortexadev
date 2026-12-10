// Server-side safety net for `nodes.v1` writes.
//
// The registry mirror in nodes-store.ts pushes the *browser tab's whole local
// snapshot*. A tab that hydrated once and then sat open while another admin (or
// the installer) added/edited nodes will later push a stale, shorter array and
// overwrite the server copy: nodes vanish, and admin-owned fields (root VPS
// domain, panel domain, data limit) come back blank on every node except the
// installer-seeded master. The same write used to prune the bearer-secret vault
// for the "missing" ids, which silently broke every RPC to those nodes.
//
// This guard makes such a write non-destructive instead:
//   • a row present server-side but missing from the payload is RESTORED,
//     unless its id is explicitly tombstoned (`nodes.deleted.v1`);
//   • an admin-owned field that the payload blanks while the stored row has a
//     value is PRESERVED.
// Deletes still work, because they are an explicit signal, not an omission.

import { kvGet } from "./panel-store.server";

type Row = Record<string, unknown> & { id?: unknown; uuid?: unknown };

/** Fields only an admin sets. A thin/stale row must never blank these.
 *  Kept in sync with ADMIN_OWNED_FIELDS in nodes-store.ts: the browser guarded
 *  more fields than the server did, so a just-added node could come back from
 *  the server with its address, ports, city or protocol list emptied even though
 *  both domains survived. */
const ADMIN_FIELDS = [
  "vpnDomain",
  "panelDomain",
  "trafficLimitGiB",
  "tag",
  "label",
  "country",
  "city",
  "ip",
  "sshPort",
  "sshWsTlsPorts",
  "sshWsPlainPorts",
  "allowedPanelIps",
  "protocols",
  "xrayTransports",
  "providerId",
  "providerPlanId",
  "provisioned",
  "bearerSecret",
] as const;

/** Settings stamped by `adminEditedAt`; a payload with an older stamp keeps
 *  the stored values. Mirrors ADMIN_EDIT_FIELDS in nodes-store.ts. */
const EDIT_STAMPED_FIELDS = [
  "vpnDomain", "panelDomain", "tag", "country", "city", "trafficLimitGiB",
  "sshPort", "sshWsTlsPorts", "sshWsPlainPorts", "providerId", "providerPlanId",
] as const;

function rows(value: unknown): Row[] | null {
  return Array.isArray(value) ? (value as Row[]) : null;
}

function keyOf(row: Row): string {
  const uuid = typeof row.uuid === "string" ? row.uuid : "";
  const id = typeof row.id === "string" ? row.id : "";
  return uuid || id;
}

function identifiers(row: Row): string[] {
  return [row.uuid, row.id].filter((v): v is string => typeof v === "string" && !!v);
}

function blank(v: unknown): boolean {
  return v === undefined || v === null || v === "" || v === 0 || (Array.isArray(v) && !v.length);
}

/** Ids the panel considers deleted — an omission for these is intentional. */
export function tombstonedNodeIds(): Set<string> {
  const raw = kvGet("panel:kv:nodes.deleted.v1");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return new Set();
  return new Set(Object.keys(raw as Record<string, unknown>));
}

export interface GuardResult {
  value: unknown;
  /** Node keys re-added because the payload dropped them without a tombstone. */
  restored: string[];
  /** "<nodeKey>.<field>" entries kept because the payload blanked them. */
  preserved: string[];
}

export function guardNodeRegistryWrite(incoming: unknown): GuardResult {
  const next = rows(incoming);
  if (!next) return { value: incoming, restored: [], preserved: [] };

  const stored = rows(kvGet("panel:kv:nodes.v1")) ?? [];
  if (!stored.length) return { value: incoming, restored: [], preserved: [] };

  const deleted = tombstonedNodeIds();
  const seen = new Set<string>();
  for (const row of next) for (const ident of identifiers(row)) seen.add(ident);

  const preserved: string[] = [];
  const byKey = new Map<string, Row>();
  for (const row of stored) {
    for (const ident of identifiers(row)) byKey.set(ident, row);
  }

  const merged = next.map((row) => {
    const prev = identifiers(row).map((i) => byKey.get(i)).find(Boolean);
    if (!prev) return row;
    const out: Row = { ...row };
    const storedStatus = Number(prev.statusEditedAt) || 0;
    const incomingStatus = Number(row.statusEditedAt) || 0;
    if ((storedStatus > 0 && storedStatus >= incomingStatus) ||
        (prev.status === "disabled" && /^NIC quota reached/i.test(String(prev.lastError ?? "")) &&
         storedStatus >= incomingStatus)) {
      if (row.status !== prev.status) preserved.push(`${keyOf(row)}.status`);
      out.status = prev.status;
      out.statusEditedAt = prev.statusEditedAt;
      if (prev.status === "disabled") out.lastError = prev.lastError;
    }
    const storedEdit = Number(prev.adminEditedAt) || 0;
    if (storedEdit > (Number(row.adminEditedAt) || 0)) {
      for (const field of EDIT_STAMPED_FIELDS) {
        if (JSON.stringify(out[field]) !== JSON.stringify(prev[field])) preserved.push(`${keyOf(row)}.${field}`);
        out[field] = prev[field];
      }
      out.adminEditedAt = storedEdit;
    }
    for (const field of ADMIN_FIELDS) {
      if (blank(out[field]) && !blank(prev[field])) {
        out[field] = prev[field];
        preserved.push(`${keyOf(row)}.${field}`);
      }
    }
    return out;
  });

  const restored: string[] = [];
  for (const row of stored) {
    const idents = identifiers(row);
    if (!idents.length) continue;
    if (idents.some((i) => seen.has(i))) continue;
    if (idents.some((i) => deleted.has(i))) continue; // explicit delete
    merged.push(row);
    restored.push(keyOf(row));
  }

  if (restored.length || preserved.length) {
    console.warn(
      `[registry-guard] non-destructive merge applied to nodes.v1 — restored: ${restored.join(", ") || "none"}; preserved: ${preserved.join(", ") || "none"}`,
    );
  }

  return { value: merged, restored, preserved };
}
