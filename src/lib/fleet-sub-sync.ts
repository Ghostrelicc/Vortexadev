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
    });
  }
  return out;
}


type FleetAccount = string | { id: string; protocol?: string; accountUuid?: string; uuid?: string };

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
    const id = typeof entry === "string" ? entry : String(entry.id);
    const scope = findScopeEntry(knownScopes, entry)?.scope;
    if (!scope || scopeAccountKeys(entry).some((ref) => pending.has(ref))) continue;
    const proto = typeof entry === "string" ? undefined : entry.protocol;
    const group = proto === undefined ? undefined
      : proto === "ssh" ? "ssh" : proto === "zivpn" ? "zivpn" : "xray";
    const selected = scope.restricted && Array.isArray(scope.nodes) ? scope.nodes : [];
    const globals = scope.protocols;
    if (group && globals?.length && !globals.includes(group)) {
      scopes[id] = [];
      continue;
    }
    scopes[id] = Array.from(new Set(selected.flatMap((ref) => {
      const node = nodesByRef.get(ref.toLowerCase());
      const override = scope.protoByNode?.[ref] ?? (node ? scope.protoByNode?.[node.id] ?? scope.protoByNode?.[node.uuid] : undefined);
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
  opts: { merge?: boolean } = {},
): Promise<void> {
  if (typeof window === "undefined" || IS_PREVIEW) return;
  if (accounts?.length && !scopesHydrated()) await refreshScopesFromServer();
  const { allNodeConfigs, accountConfigMap } = await import("@/lib/node-configs-store");
  const nodes = nodesHydrated() ? fleetSubNodes() : undefined;
  const live = new Set(nodes?.map((n) => n.id));
  const configs = Object.values(allNodeConfigs())
    .flat()
    .filter((c) => c.enabled && live.has(c.nodeId))
    .map((c) => ({
      id: c.id, nodeId: c.nodeId, name: c.name, protocol: c.protocol, transport: c.transport,
      security: c.security, address: c.address, host: c.host, sni: c.sni, port: c.port,
      path: c.path, allowInsecure: c.allowInsecure, alpn: c.alpn ?? "", fingerprint: c.fingerprint ?? "chrome",
      flow: c.flow ?? "", xhttpMode: c.xhttpMode ?? "auto", headerHost: c.headerHost ?? "",
      grpcMultiMode: c.grpcMultiMode !== false, vlessEncryption: c.vlessEncryption ?? "",
      vlessDecryption: c.vlessDecryption ?? "", realityServerNames: c.realityServerNames ?? [],
      realityShortIds: c.realityShortIds ?? [], realitySpiderX: c.realitySpiderX ?? "",
      sniffingMode: c.sniffingMode ?? "default", sniffingDestOverride: c.sniffingDestOverride ?? ["http", "tls", "quic"],
      sniffingMetadataOnly: c.sniffingMetadataOnly ?? "default", sniffingRouteOnly: c.sniffingRouteOnly ?? "default",
      sniffingDomainsExcluded: c.sniffingDomainsExcluded ?? [], sniffingIpsExcluded: c.sniffingIpsExcluded ?? [],
      sockoptMode: c.sockoptMode ?? "default", sockoptTcpFastOpen: c.sockoptTcpFastOpen ?? "default",
      sockoptTcpCongestion: c.sockoptTcpCongestion ?? "",
      sockoptTcpKeepAliveIdle: c.sockoptTcpKeepAliveIdle ?? null,
      sockoptTcpKeepAliveInterval: c.sockoptTcpKeepAliveInterval ?? null,
      sockoptAcceptProxyProtocol: c.sockoptAcceptProxyProtocol ?? "default",
      sockoptTcpWindowClamp: c.sockoptTcpWindowClamp ?? null,
      sockoptTcpUserTimeout: c.sockoptTcpUserTimeout ?? null,
      allocateStrategy: c.allocateStrategy ?? "default", allocateRefresh: c.allocateRefresh ?? null,
      allocateConcurrency: c.allocateConcurrency ?? null,
      muxMode: c.muxMode ?? "default", muxConcurrency: c.muxConcurrency ?? null,
      xmuxMode: c.xmuxMode ?? "default", xmuxMaxConcurrency: c.xmuxMaxConcurrency ?? "16-32",
      xmuxMaxConnections: c.xmuxMaxConnections ?? "0", xmuxCMaxReuseTimes: c.xmuxCMaxReuseTimes ?? "0",
      xmuxHMaxRequestTimes: c.xmuxHMaxRequestTimes ?? "600-900", xmuxHMaxReusableSecs: c.xmuxHMaxReusableSecs ?? "1800-3000",
      xmuxHKeepAlivePeriod: c.xmuxHKeepAlivePeriod ?? 0,
    }));
  const payload: {
    nodes?: FleetSubNode[];
    scopes?: Record<string, string[]>;
    scopesMerge?: boolean;
    configs?: typeof configs;
    accountConfigs: Record<string, string[]>;
  } = {
    nodes,
    configs: nodes ? configs : undefined,
    accountConfigs: accountConfigMap(),
  };
  if (accounts?.length && scopesHydrated()) {
    payload.scopes = fleetScopes(accounts);
    if (opts.merge) payload.scopesMerge = true;
  }
  const body = JSON.stringify(payload);
  if (body === lastPayload) return;
  try {
    const response = await fetch("/api/fleet/sub-nodes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body,
    });
    if (!response.ok) throw new Error("Subscription assignments could not be saved");
    lastPayload = body;
  } catch {
    lastPayload = ""; // retry on the next call
  }
}
