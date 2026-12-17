import { newConfigId, validateConfig, type NodeConfig } from "./node-configs";
import { listNodeConfigs, saveNodeConfig } from "./node-configs-store";
import { syncPolicyToNodes, type NodeRow } from "./nodes-store";

export function copyForNode(base: NodeConfig, source: NodeRow, target: NodeRow, prev?: NodeConfig): NodeConfig {
  const root = (source.vpnDomain || "").toLowerCase();
  const swap = (v: string) => (v && v === root ? (target.vpnDomain || "").toLowerCase() : v);
  return {
    ...base,
    id: prev?.id ?? newConfigId(),
    nodeId: target.id,
    host: swap(base.host),
    address: swap(base.address),
    sni: swap(base.sni),
    headerHost: swap(base.headerHost ?? "") || base.headerHost,
    enabled: prev ? prev.enabled : base.enabled,
    createdAt: prev?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };
}

export async function syncNodeConfigsToAll(source: NodeRow, fleet: NodeRow[]): Promise<{ pushed: number; skipped: string[] }> {
  const skipped: string[] = [];
  let pushed = 0;
  for (const cfg of listNodeConfigs(source.id)) {
    const base = cfg.groupId ? cfg : { ...cfg, groupId: newConfigId() };
    if (!cfg.groupId) await saveNodeConfig(base);
    for (const node of fleet) {
      if (node.id === source.id) continue;
      const list = listNodeConfigs(node.id);
      const prev = list.find((x) => x.groupId === base.groupId);
      const copy = copyForNode(base, source, node, prev);
      if (Object.keys(validateConfig(copy, list.filter((x) => x.id !== copy.id))).length) {
        skipped.push(`${cfg.name} → ${node.id}`);
        continue;
      }
      await saveNodeConfig(copy);
      pushed++;
    }
  }
  for (const node of fleet) syncPolicyToNodes(node.id);
  return { pushed, skipped };
}
