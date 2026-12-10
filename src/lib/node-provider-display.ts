// Shared "how do we name a node to a human" helper.
//
// Rules (same on the admin account page and the public subscription page):
//   • If the node has an infrastructure provider assigned, the provider NAME
//     is the label — never "Node 1" / "Node 2". Its logo is shown when known.
//   • Nodes are grouped by country. Two nodes in the same country are NOT two
//     unrelated entries: they share the country group and are numbered 1, 2, …
//   • A single node still shows its provider (no generic numbering).

import { listNodes, countryName, flagFor, cityLabel, type NodeRow } from "./nodes-store";
import { listProviders, fallbackLogo, type InfraProvider } from "./infra-providers-store";

export interface NodeIdentity {
  nodeId: string;
  node?: NodeRow;
  /** Country code (uppercase) or "XX" when unknown. */
  country: string;
  countryLabel: string;
  flag: string;
  city: string;
  providerName: string;
  providerLogo: string;
  /** 1-based position inside its country group. */
  index: number;
  /** How many nodes this account has in that country. */
  total: number;
  /** Provider name (preferred) or country name, suffixed with the index when
   *  the country holds more than one node. */
  label: string;
}

export function providerFor(
  node: NodeRow | undefined,
  providers: InfraProvider[] = listProviders(),
): { name: string; logo: string } | null {
  if (!node?.providerId) return null;
  const p = providers.find((x) => x.id === node.providerId);
  if (!p) return null;
  return { name: p.name || "", logo: p.logoUrl || fallbackLogo(p.url) || "" };
}

function sortKey(n: NodeRow | undefined, id: string): string {
  if (!n) return id;
  const seq = typeof n.seq === "number" && n.seq > 0 ? String(n.seq).padStart(4, "0") : "9999";
  return `${(n.city || "").toLowerCase()}|${seq}|${n.id}`;
}

/**
 * Build a `nodeId -> identity` map for the given node ids, numbering the
 * members of each country group. Pass the ids an account is actually assigned
 * to, so numbering reflects what the user sees.
 */
export function nodeIdentities(
  nodeIds: readonly string[],
  nodes: NodeRow[] = listNodes(),
  providers: InfraProvider[] = listProviders(),
): Map<string, NodeIdentity> {
  const ids = Array.from(new Set(nodeIds.filter(Boolean)));
  const byCountry = new Map<string, string[]>();
  for (const id of ids) {
    const node = nodes.find((n) => n.id === id || n.uuid === id);
    const cc = (node?.country || "XX").toUpperCase();
    const arr = byCountry.get(cc) ?? [];
    arr.push(id);
    byCountry.set(cc, arr);
  }

  const out = new Map<string, NodeIdentity>();
  for (const [cc, group] of byCountry) {
    const sorted = group
      .slice()
      .sort((a, b) =>
        sortKey(
          nodes.find((n) => n.id === a || n.uuid === a),
          a,
        ).localeCompare(sortKey(nodes.find((n) => n.id === b || n.uuid === b), b)),
      );
    sorted.forEach((id, i) => {
      const node = nodes.find((n) => n.id === id || n.uuid === id);
      const prov = providerFor(node, providers);
      const cLabel = cc === "XX" ? node?.tag || node?.id || id : countryName(cc);
      const base = prov?.name || cLabel;
      out.set(id, {
        nodeId: id,
        node,
        country: cc,
        countryLabel: cLabel,
        flag: cc === "XX" ? "🖥️" : flagFor(cc),
        city: cityLabel(node?.city, node?.seq),
        providerName: prov?.name ?? "",
        providerLogo: prov?.logo ?? "",
        index: i + 1,
        total: sorted.length,
        label: sorted.length > 1 ? `${base} ${i + 1}` : base,
      });
    });
  }
  return out;
}
