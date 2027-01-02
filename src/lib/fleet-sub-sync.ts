// Push the node fleet + per-account node scope to the master agent so the
// PUBLIC subscription page can advertise every node assigned to a user.
//
// The agent's SQLite DB only knows about the box it runs on: `connection_profiles`
// resolved a single host from kv, so `/sub/<token>` always rendered exactly one
// node group no matter how many nodes the admin had assigned to that account.
// The fleet lives in the panel, so the panel mirrors it into the agent under
// `fleet.subNodes` / `fleet.accountNodes` (see POST /fleet/sub-nodes).

import { listNodes, nodesHydrated, countryName, flagFor, cityLabel, type NodeRow } from "@/lib/nodes-store";
import { listProviders } from "@/lib/infra-providers-store";
import { providerFor } from "@/lib/node-provider-display";
import { getPanelBoxDomain } from "@/lib/panel-box-domain";
import { isPrivateAddress } from "@/lib/transport-ports";

import {
  allScopes,
  refreshScopesFromServer,
  scopesHydrated,
  unconfirmedScopeIds,
} from "@/lib/account-node-scope-store";

import { findScopeEntry, scopeAccountKeys } from "@/lib/account-scope-match";

const IS_PREVIEW =
  typeof window !== "undefined" &&
  /lovable\.(app|dev)$|lovableproject\.com$|localhost|127\.0\.0\.1/.test(window.location.hostname);

export interface FleetSubNode {
  id: string;
  host: string;
  label: string;
  country: string;
  master: boolean;
  /** Stable id aliases accepted by account scope (id and immutable UUID). */
  aliases?: string[];
  /** Full country name, so the subscription page never has to map codes. */
  countryName: string;
  flag: string;
  city: string;
  /** Infrastructure provider, when one is configured for the node. The
   *  subscription UI shows this instead of a generic "Node 1" label. */
  provider: string;
  providerLogo: string;
  protocols: string[];
}


/** The address clients should dial for this node — same precedence the panel
 *  uses when it builds connection strings locally. */
function hostOf(n: NodeRow): string {
  // Must match `hostFor()` in connection-profiles.ts: a subscription is a
  // client-facing document, so a raw node IP is never advertised (public IPs
  // leak infrastructure, private ones cannot connect). The panel box may fall
  // back to its own VPN domain, which it keeps in settings rather than on the
  // node row.
  const dialable = (v?: string) => {
    const s = (v ?? "").trim().toLowerCase();
    if (!s || s.startsWith("*.")) return "";
    return isPrivateAddress(s) ? "" : s;
  };
  const isPanelBox = !!n.isMaster || n.id === "local-01";
  return dialable(n.vpnDomain) || (isPanelBox ? dialable(getPanelBoxDomain()) : "");
}

function labelOf(n: NodeRow): string {
  const cc = (n.country || "").toUpperCase();
  const country = countryName(cc) || cc;
  // Flag + FULL country name, matching the panel's own connection strings, so a
  // subscription and a copied link name the same server identically.
  const flag = flagFor(cc);
  const head = `${flag ? `${flag} ` : ""}${country}`.trim();
  // The backend appends protocol, transport, security and username. Keep the
  // node part to flag + country so remarks have one stable requested format.
  return head;
}


export function fleetSubNodes(): FleetSubNode[] {
  const out: FleetSubNode[] = [];
  const seen = new Set<string>();
  const providers = listProviders();
  for (const n of listNodes()) {
    if (n.status === "disabled") continue;
    const host = hostOf(n);
    if (!host || seen.has(host.toLowerCase())) continue;
    seen.add(host.toLowerCase());
    const cc = (n.country || "").toUpperCase();
    const prov = providerFor(n, providers);
    out.push({
      id: n.id,
      host,
      label: labelOf(n),
      country: cc,
      master: Boolean(n.isMaster),
      aliases: Array.from(new Set([n.id, n.uuid].filter(Boolean))),
      countryName: cc ? countryName(cc) : "",
      flag: cc ? flagFor(cc) : "",
      city: cityLabel(n.city, n.seq),
      provider: prov?.name ?? "",
      providerLogo: prov?.logo ?? "",
      protocols: n.protocols,
    });
  }
  return out;
}


type FleetAccount = string | {
  id: string;
  protocol?: string;
  accountUuid?: string;
  uuid?: string;
  planNodeIds?: string[];
};

export function fleetScopes(
  accounts: readonly FleetAccount[],
): Record<string, string[]> {
  const scopes: Record<string, string[]> = {};
  const knownScopes = allScopes();
  const pending = unconfirmedScopeIds();
  const nodesByRef = new Map(listNodes().flatMap((node) =>
    [node.id, node.uuid].filter(Boolean).map((ref) => [ref.toLowerCase(), node] as const),
  ));
  for (const entry of accounts) {
    const id = typeof entry === "string" ? entry : String(entry.id ?? "").trim();
    if (!id) continue;
    const scope = findScopeEntry(knownScopes, entry)?.scope;
    const planNodes = typeof entry === "string" ? undefined : entry.planNodeIds;
    // No stored assignment AND no plan default: leave the backend's entry
    // alone instead of emitting [] (which used to wipe a valid assignment).
    if (!scope && !planNodes?.length) continue;
    if (scopeAccountKeys(entry).some((ref) => pending.has(ref))) continue;
    const proto = typeof entry === "string" ? undefined : entry.protocol;
    const group = proto === undefined ? undefined
      : proto === "ssh" ? "ssh" : proto === "zivpn" ? "zivpn" : "xray";
    // Same precedence as getScope(): a stored non-empty assignment wins, an
    // empty stored entry falls back to the plan's node list.
    const stored = Array.isArray(scope?.nodes) && scope.nodes.length && scope.restricted !== false
      ? scope.nodes
      : [];
    const selected = stored.length ? stored : (planNodes ?? []);
    const globals = scope?.protocols;
    if (group && globals?.length && !globals.includes(group)) {
      scopes[id] = [];
      continue;
    }
    scopes[id] = Array.from(new Set(selected.flatMap((ref) => {
      const node = nodesByRef.get(ref.toLowerCase());
      const override = scope?.protoByNode?.[ref] ?? (node ? scope?.protoByNode?.[node.id] ?? scope?.protoByNode?.[node.uuid] : undefined);
      return group && !globals?.length && override && !override.includes(group) ? [] : [node?.id ?? ref];
    })));
  }
  return scopes;
}

let lastPayload = "";

/**
 * Mirror the fleet to the agent. Safe to call often — identical payloads are
 * skipped, failures are swallowed (the panel keeps working offline).
 *
 * `accounts` is OPTIONAL and the distinction matters: passing nothing sends
 * the node list only and leaves the agent's scope map untouched. Previously
 * the default was `[]`, which serialised as `scopes: {}` — and since the agent
 * reads "no entry for this account" as "every node", simply opening the Nodes
 * page wiped every per-user restriction on the public subscription until the
 * Accounts page was visited again. That is the bug where a user's sub link
 * listed nodes they were never assigned.
 */
export async function syncFleetToAgent(
  accounts?: readonly FleetAccount[],
  opts: { merge?: boolean; force?: boolean } = {},
): Promise<void> {
  if (typeof window === "undefined" || IS_PREVIEW) return;
  if (accounts?.length && !scopesHydrated()) await refreshScopesFromServer();
  const { allNodeConfigs, accountConfigMap } = await import("@/lib/node-configs-store");
  const { getCachedGlobalXraySettings, hydrateGlobalXraySettings } = await import("@/lib/global-xray-settings");
  await hydrateGlobalXraySettings();
  const nodes = nodesHydrated() ? fleetSubNodes() : undefined;
  const configRevision = Object.values(allNodeConfigs()).flat()
    .map(({ id, nodeId, updatedAt }) => [nodeId, id, updatedAt]);
  const xraySettings = getCachedGlobalXraySettings();
  const payload: {
    nodes?: FleetSubNode[];
    scopes?: Record<string, string[]>;
    scopesMerge?: boolean;
    accountConfigs: Record<string, string[]>;
    xraySettings?: unknown;
  } = {
    nodes,
    accountConfigs: accountConfigMap(),
    xraySettings: xraySettings ?? undefined,
  };
  if (accounts?.length && scopesHydrated()) {
    payload.scopes = fleetScopes(accounts);
    if (opts.merge) payload.scopesMerge = true;
  }
  const body = JSON.stringify(payload);
  const revision = JSON.stringify([body, configRevision]);
  if (!opts.force && revision === lastPayload) return;
  try {
    const response = await fetch("/api/fleet/sub-nodes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body,
    });
    if (!response.ok) throw new Error("Subscription assignments could not be saved");
    lastPayload = revision;
  } catch {
    lastPayload = ""; // retry on the next call
  }
}
