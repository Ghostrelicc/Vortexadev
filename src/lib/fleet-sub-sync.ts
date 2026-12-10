// Push the node fleet + per-account node scope to the master agent so the
// PUBLIC subscription page can advertise every node assigned to a user.
//
// The agent's SQLite DB only knows about the box it runs on: `connection_profiles`
// resolved a single host from kv, so `/sub/<token>` always rendered exactly one
// node group no matter how many nodes the admin had assigned to that account.
// The fleet lives in the panel, so the panel mirrors it into the agent under
// `fleet.subNodes` / `fleet.accountNodes` (see POST /fleet/sub-nodes).

import { listNodes, countryName, flagFor, cityLabel, type NodeRow } from "@/lib/nodes-store";
import { listProviders } from "@/lib/infra-providers-store";
import { providerFor } from "@/lib/node-provider-display";
import { getPanelBoxDomain } from "@/lib/panel-box-domain";
import { isPrivateAddress } from "@/lib/transport-ports";

import {
  scopeAllowsNode,
  scopeAllowsProtocol,
} from "@/lib/account-node-scope-store";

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


/**
 * accountId -> the node ids that account may be advertised on.
 *
 * THE SUBSCRIPTION LEAK. The old version omitted every unrestricted account
 * and relied on the agent's "omitted = all nodes in the list" default. Two
 * things went wrong with that:
 *
 *   1. "All nodes" on the agent meant literally every node in `fleetSubNodes()`
 *      — including nodes never assigned to anybody. The panel's own filter
 *      (`scopeAllowsNode`) only allows PROVISIONED nodes for an unrestricted
 *      account, so the panel showed N nodes while /sub/<token> showed N+M.
 *   2. Protocol scoping was never sent at all, so a user granted only SSH still
 *      got xray entries from nodes the admin never gave them.
 *
 * Now every account we are told about gets an EXPLICIT allow-list, resolved
 * with the same helpers the panel UI uses, so the subscription can never be
 * wider than the account detail page.
 */
export function fleetScopes(
  accounts: readonly (string | { id: string; protocol?: string })[],
): Record<string, string[]> {
  const scopes: Record<string, string[]> = {};
  const rows = listNodes().filter((n) => n.status !== "disabled" && hostOf(n));
  for (const entry of accounts) {
    const id = typeof entry === "string" ? entry : String(entry.id);
    const proto = typeof entry === "string" ? undefined : entry.protocol;
    const group: "ssh" | "xray" | "zivpn" | undefined =
      proto === undefined ? undefined
        : proto === "ssh" ? "ssh"
          : proto === "zivpn" ? "zivpn"
            : "xray";
    scopes[id] = rows
      .filter((n) => {
        // Node-level grant (honours `restricted` + the provisioned default).
        if (!scopeAllowsNode(id, n.id, n)) return false;
        if (!group) return true;
        // Protocol-level grant, plus "does the node even run it".
        const runs = !n.protocols?.length || n.protocols.includes(group);
        return runs && scopeAllowsProtocol(id, n.id, group);
      })
      .map((n) => n.id);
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
  accounts?: readonly (string | { id: string; protocol?: string })[],
  opts: { merge?: boolean } = {},
): Promise<void> {
  if (typeof window === "undefined" || IS_PREVIEW) return;
  const { allNodeConfigs, accountConfigMap } = await import("@/lib/node-configs-store");
  const nodes = fleetSubNodes();
  const live = new Set(nodes.map((n) => n.id));
  const configs = Object.values(allNodeConfigs())
    .flat()
    .filter((c) => c.enabled && live.has(c.nodeId))
    .map((c) => ({
      id: c.id, nodeId: c.nodeId, name: c.name, protocol: c.protocol, transport: c.transport,
      security: c.security, address: c.address, host: c.host, sni: c.sni, port: c.port,
      path: c.path, allowInsecure: c.allowInsecure, alpn: c.alpn ?? "", fingerprint: c.fingerprint ?? "chrome",
      flow: c.flow ?? "", realityServerNames: c.realityServerNames ?? [], realityShortIds: c.realityShortIds ?? [],
    }));
  const payload: {
    nodes: FleetSubNode[];
    scopes?: Record<string, string[]>;
    scopesMerge?: boolean;
    configs: typeof configs;
    accountConfigs: Record<string, string[]>;
  } = {
    nodes,
    configs,
    accountConfigs: accountConfigMap(),
  };
  if (accounts && accounts.length) {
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
