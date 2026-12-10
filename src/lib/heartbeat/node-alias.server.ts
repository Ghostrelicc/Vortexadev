// One physical node, several names.
//
// A node is known to the panel by its registry row id, but an agent may report
// itself under its label or its immutable uuid. Every keyed store (pending user
// sets, the per-user byte ledger, hourly buckets) is written under whatever name
// arrived, so the SAME box could end up filed twice — and the account usage
// figure, which SUMS the per-node ledger rows, then read double.
//
// Resolve every name to one canonical registry id so those rows collapse again.
//
// THE "added the node by hand, it is online, but every push says queued for
// first heartbeat" BUG: an operator who creates the registry row in the panel
// picks the label. The agent on the box reports its OWN label/uuid, so the pin,
// the beat and the usage ledger are filed under a name the push path never
// looks at. Both names point at the same address, so the address is the bridge:
// rows and beats that share a panel domain or IP are one node, and every name
// either of them uses is an alias of the other.

import { kvGet } from "@/lib/panel-store.server";
import { beats } from "@/lib/heartbeat/state.server";

type Row = { id?: string; uuid?: string; panelDomain?: string; ip?: string };

let cached: { rows: unknown; beatStamp: string; byName: Map<string, string[]> } | null = null;

const clean = (v: unknown): string => String(v ?? "").trim();
const addr = (v: unknown): string => clean(v).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

/** Cheap fingerprint of the beat key set, so the index is rebuilt when a new
 *  node starts beating but not on every single beat. */
function beatStamp(): string {
  try {
    return `${beats.size}:${[...beats.keys()].join(",")}`;
  } catch {
    return "";
  }
}

function index(): Map<string, string[]> {
  let rows: unknown = null;
  try {
    rows = kvGet("panel:kv:nodes.v1");
  } catch {
    rows = null;
  }
  const stamp = beatStamp();
  if (cached && cached.rows === rows && cached.beatStamp === stamp) return cached.byName;

  // Union-find over names: every group is one physical node.
  const groupOf = new Map<string, Set<string>>();
  const link = (names: string[]) => {
    const list = names.map(clean).filter(Boolean);
    if (!list.length) return;
    const merged = new Set<string>();
    for (const n of list) {
      const existing = groupOf.get(n);
      if (existing) for (const m of existing) merged.add(m);
      merged.add(n);
    }
    for (const n of merged) groupOf.set(n, merged);
  };

  // Addresses are not node names — they only say which names belong together,
  // so they are collected separately and never returned as aliases.
  const byAddress = new Map<string, string[]>();
  const registryIds = new Set<string>();
  const addAddress = (address: string, names: string[]) => {
    if (!address) return;
    byAddress.set(address, [...(byAddress.get(address) ?? []), ...names]);
  };

  if (Array.isArray(rows)) {
    for (const row of rows as Row[]) {
      const id = clean(row?.id);
      const names = [id, clean(row?.uuid)].filter(Boolean);
      if (!names.length) continue;
      if (id) registryIds.add(id);
      link(names);
      addAddress(addr(row?.panelDomain), names);
      addAddress(addr(row?.ip), names);
    }
  }

  // Names the agents themselves report. A beat's key, its uuid and the API
  // domain it was installed with all belong to the same box.
  try {
    for (const [key, beat] of beats.entries()) {
      const names = [clean(key), clean(beat?.nodeUuid)].filter(Boolean);
      if (!names.length) continue;
      link(names);
      addAddress(addr(beat?.panelDomain), names);
    }
  } catch {
    /* heartbeat state not available in this process */
  }

  // Only now link by address, and only when the address is unambiguous. Two
  // registry rows that happen to share a domain are two nodes, not one —
  // merging them would cross-feed their user sets and usage ledgers.
  for (const names of byAddress.values()) {
    const ids = new Set(names.filter((n) => registryIds.has(n)));
    if (ids.size > 1) continue;
    link(names);
  }


  const byName = new Map<string, string[]>();
  for (const [name, group] of groupOf.entries()) {
    // Registry ids first: canonicalNodeId() must keep returning the panel's
    // own id for a node the panel knows about.
    const ids = [...group].filter((n) => registryIds.has(n));
    const ordered = [...ids, ...[...group].filter((n) => !ids.includes(n))];
    byName.set(name, ordered);
  }


  cached = { rows, beatStamp: stamp, byName };
  return byName;
}

/** Every name this node answers to (always includes the given key). */
export function nodeAliases(nodeId: string): string[] {
  const key = String(nodeId ?? "").trim();
  if (!key) return [];
  const names = index().get(key);
  if (!names) return [key];
  return [key, ...names.filter((n) => n !== key)];
}

/** The registry row id for any known alias; the key itself when unknown. */
export function canonicalNodeId(nodeId: string): string {
  const key = String(nodeId ?? "").trim();
  if (!key) return key;
  const names = index().get(key);
  return names?.[0] || key;
}
