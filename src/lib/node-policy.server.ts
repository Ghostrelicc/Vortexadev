// Server-owned node enforcement policy.
//
// This is the panel-process twin of `node-policy.ts` (which runs in the admin's
// browser). It exists because a node must never be handed a policy that was
// assembled from whatever happened to be cached in one tab: ports, DNS, the
// blocklist and the outbound routing table are read straight from the agent
// API, and the per-node override comes from the mirrored panel state — the
// same durable rows the browser mirror writes into. One store, one answer.

import { agentRead } from "@/lib/agent-read.server";
import { agentFetch, internalAgentCall, type AgentCall } from "@/lib/fleet.server";
import { loadEntries } from "@/lib/db/panel-state.repo.server";
import { resolveTorrentBlock } from "@/lib/node-routing-store";
import { kvGet } from "@/lib/panel-store.server";
import { BUILTIN_LISTENER_KEY, builtinListeners } from "@/lib/builtin-listeners";
import { effectiveXrayRuleSet, XRAY_RULE_SETS_KEY, type XrayRuleSet, type XrayRuleSetScopes } from "@/lib/xray-rule-sets";
import { cleanGlobalXraySettings, GLOBAL_XRAY_SETTINGS_KEY, type GlobalXraySettings } from "@/lib/global-xray-settings";

const ROUTING_KEY = "grvpn.node-routing.v1";

export interface NodePolicy {
  xrayRuleSet?: XrayRuleSet;
  builtinListeners?: ReturnType<typeof builtinListeners>;
  xraySettings?: GlobalXraySettings;
  ports: { tcp: string[]; udp: string[] };
  dns: { primary: string; secondary: string; blockDoh: boolean };
  outbounds: Array<{ id: string; name: string; kind: string; config: Record<string, unknown> }>;
  policy: { default: string | null; byProtocol: Record<string, string | null> };
  blockedDomains: string[];
  /** Node-wide torrent switch; torrents are allowed unless this is true. */
  blockTorrent: boolean;
}

export const EMPTY_NODE_POLICY: NodePolicy = {
  ports: { tcp: [], udp: [] },
  dns: { primary: "", secondary: "", blockDoh: false },
  outbounds: [],
  policy: { default: null, byProtocol: {} },
  blockedDomains: [],
  blockTorrent: false,
};

interface RoutingOverride {
  ports?: { tcp?: string[]; udp?: string[] };
  dns?: { primary?: string; secondary?: string; block_doh?: boolean };
  policy?: { default?: string | null; byProtocol?: Record<string, string | null> };
  torrent?: { block?: boolean };
}

async function readRoutingOverride(nodeId: string): Promise<RoutingOverride> {
  try {
    const entries = await loadEntries([ROUTING_KEY]);
    const raw = entries[ROUTING_KEY];
    if (!raw) return {};
    const all = JSON.parse(raw) as Record<string, RoutingOverride>;
    return (all && typeof all === "object" ? all[nodeId] : undefined) ?? {};
  } catch {
    return {};
  }
}

interface OutboundRow {
  id: string;
  name?: string;
  kind?: string;
  status?: string;
  config?: Record<string, unknown>;
}

/** Resolve the effective policy for one node: override -> global -> default. */
export async function buildNodePolicyServer(
  nodeId: string,
  call: AgentCall = internalAgentCall(),
  freshOutbounds = false,
): Promise<NodePolicy> {
  const [override, ports, dns, outbounds, policy, blocklist, nodeBlock, torrent] = await Promise.all([
    readRoutingOverride(nodeId),
    agentRead<{ tcp?: string[]; udp?: string[] }>(call, "/routing/ports"),
    agentRead<{ primary?: string; secondary?: string; block_doh?: boolean }>(call, "/routing/dns"),
    agentRead<OutboundRow[]>(call, "/outbounds", { forceRefresh: freshOutbounds }),
    agentRead<{ default?: string | null; byProtocol?: Record<string, string | null> }>(call, "/outbounds/policy", { forceRefresh: freshOutbounds }),
    agentRead<{ domains?: string[] }>(call, "/blocklist"),
    agentRead<{ domains?: string[] }>(call, `/blocklist/node/${encodeURIComponent(nodeId)}`),
    agentRead<{ block?: boolean }>(call, "/routing/torrent"),
  ]);


  const usable = (Array.isArray(outbounds) ? outbounds : []).filter((o) => {
    const installedNodeId = String((o.config ?? {})["nodeId"] ?? "");
    return o.status === "active" && (!installedNodeId || installedNodeId === nodeId);
  });

  // A node's blocklist is the global list plus its own additions, de-duped.
  const domains = new Set<string>([...(blocklist?.domains ?? []), ...(nodeBlock?.domains ?? [])]);
  const xrayRuleSet = effectiveXrayRuleSet(kvGet(`panel:kv:${XRAY_RULE_SETS_KEY}`) as XrayRuleSetScopes | null, nodeId);
  const listeners = builtinListeners(kvGet(`panel:kv:${BUILTIN_LISTENER_KEY}`), nodeId);
  const xraySettings = cleanGlobalXraySettings(kvGet(`panel:kv:${GLOBAL_XRAY_SETTINGS_KEY}`));

  return {
    ...(Object.keys(listeners).length ? { builtinListeners: listeners } : {}),
    xraySettings,
    ...(xrayRuleSet.domains.length || xrayRuleSet.ips.length || xrayRuleSet.autoRefresh ? { xrayRuleSet } : {}),
    ports: {
      tcp: override.ports?.tcp ?? ports?.tcp ?? [],
      udp: override.ports?.udp ?? ports?.udp ?? [],
    },
    dns: {
      primary: override.dns?.primary ?? dns?.primary ?? "",
      secondary: override.dns?.secondary ?? dns?.secondary ?? "",
      blockDoh: override.dns?.block_doh ?? dns?.block_doh ?? false,
    },
    outbounds: usable.map((o) => ({
      id: o.id,
      name: String(o.name ?? o.id),
      kind: String(o.kind ?? ""),
      config: (o.config ?? {}) as Record<string, unknown>,
    })),
    policy: {
      default: override.policy?.default ?? policy?.default ?? null,
      byProtocol: override.policy?.byProtocol ?? policy?.byProtocol ?? {},
    },
    blockedDomains: [...domains],
    blockTorrent: resolveTorrentBlock(override.torrent, torrent),
  };
}
