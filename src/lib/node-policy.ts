// Build the per-node enforcement policy that ships with every user push.
// Everything that used to be a single-server (panel-only) setting — blocked
// ports, DNS, DoH blocking, torrent blocking, custom outbounds and the
// outbound routing policy — is resolved here per node:
//   node override  ->  global setting  ->  built-in default
// The result rides inside the users.apply payload so every node applies the
// exact same rule set the panel host used before multi-node.

import type { Outbound, OutboundPolicy } from "./api";
import { getNodeRouting, resolveTorrentBlock } from "./node-routing-store";

export interface NodePolicyPayload {
  ports: { tcp: string[]; udp: string[] };
  dns: { primary: string; secondary: string; blockDoh: boolean };
  outbounds: Array<{ id: string; name: string; kind: string; config: Record<string, unknown> }>;
  policy: { default: string | null; byProtocol: Record<string, string | null> };
  blockedDomains: string[];
  /** Node-wide torrent switch; torrents are allowed unless this is true. */
  blockTorrent: boolean;
}

export const EMPTY_NODE_POLICY: NodePolicyPayload = {
  ports: { tcp: [], udp: [] },
  dns: { primary: "", secondary: "", blockDoh: false },
  outbounds: [],
  policy: { default: null, byProtocol: {} },
  blockedDomains: [],
  blockTorrent: false,
};

/** Resolve the effective policy for one node (global settings + overrides). */
export async function buildNodePolicy(nodeId: string): Promise<NodePolicyPayload> {
  const { api } = await import("./api");
  const override = getNodeRouting(nodeId);

  const [ports, dns, outbounds, policy, blocklist, nodeBlock, torrent] = await Promise.all([
    api.nodes.getPorts().catch(() => ({ tcp: [] as string[], udp: [] as string[] })),
    api.nodes.getDns().catch(() => ({ primary: "", secondary: "", block_doh: false })),
    api.outbounds.list().catch(() => [] as Outbound[]),
    api.outbounds.getPolicy().catch(() => ({ default: null, byProtocol: {} } as OutboundPolicy)),
    api.blocklist?.list?.().catch(() => ({ domains: [] as string[] })) ?? Promise.resolve({ domains: [] as string[] }),
    api.blocklist?.nodeList?.(nodeId).catch(() => ({ domains: [] as string[] })) ?? Promise.resolve({ domains: [] as string[] }),
    api.nodes.getTorrent().catch(() => ({ block: false })),
  ]);



  return {
    ports: {
      tcp: override.ports?.tcp ?? ports.tcp ?? [],
      udp: override.ports?.udp ?? ports.udp ?? [],
    },
    dns: {
      primary: override.dns?.primary ?? dns.primary ?? "",
      secondary: override.dns?.secondary ?? dns.secondary ?? "",
      blockDoh: override.dns?.block_doh ?? dns.block_doh ?? false,
    },


    outbounds: (outbounds ?? []).filter((o: any) => {
      const installedNodeId = String((o.config as Record<string, unknown> | undefined)?.nodeId ?? "");
      return o.status === "active" && (!installedNodeId || installedNodeId === nodeId);
    }).map((o: any) => ({

      id: o.id,
      name: o.name,
      kind: o.kind,
      config: (o.config ?? {}) as Record<string, unknown>,
    })),
    policy: {
      default: override.policy?.default ?? policy?.default ?? null,
      byProtocol: { ...(policy?.byProtocol ?? {}), ...(override.policy?.byProtocol ?? {}) },
    },
    // Global blocklist applies to EVERY node; per-node extras stack on top.
    blockedDomains: Array.from(new Set([
      ...(Array.isArray((blocklist as { domains?: string[] })?.domains)
        ? ((blocklist as { domains?: string[] }).domains as string[]) : []),
      ...(Array.isArray((nodeBlock as { domains?: string[] })?.domains)
        ? ((nodeBlock as { domains?: string[] }).domains as string[]) : []),
    ])),
    blockTorrent: resolveTorrentBlock(override.torrent, torrent),
  };
}
