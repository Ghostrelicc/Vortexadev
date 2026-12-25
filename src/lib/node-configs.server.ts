import { kvGet } from "@/lib/panel-store.server";
import { effectiveNodeConfigs, GLOBAL_CONFIG_SCOPE, normalizeConfig, type NodeConfig } from "@/lib/node-configs";
import { scopeAccountKeys, type ScopeAccountRef } from "@/lib/account-scope-match";

function parse(v: unknown): Record<string, unknown> {
  if (typeof v === "string") {
    try {
      const j = JSON.parse(v);
      return j && typeof j === "object" ? (j as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

export function nodeCustomConfigs(node: { id: string; uuid?: string }): NodeConfig[] {
  const all = parse(kvGet("panel:kv:nodeConfigs.v1"));
  const rows = (all[node.id] ?? (node.uuid ? all[node.uuid] : undefined)) as unknown;
  const clean = (value: unknown) => (Array.isArray(value) ? value : [])
    .map((r) => normalizeConfig(node.id, r as Partial<NodeConfig>))
    .filter((x): x is NodeConfig => !!x);
  return effectiveNodeConfigs(node.id, clean(rows), clean(all[GLOBAL_CONFIG_SCOPE]), node.uuid);
}

export function accountConfigIndex(): Map<string, Set<string>> {
  const all = parse(kvGet("panel:kv:accountConfigs.v1"));
  const index = new Map<string, Set<string>>();
  for (const [key, ids] of Object.entries(all)) {
    const normalized = key.trim().toLowerCase();
    if (Array.isArray(ids) && !index.has(normalized)) index.set(normalized, new Set(ids.map(String)));
  }
  return index;
}

export function configIdsForNode(
  account: { protocol: string } & ScopeAccountRef,
  configs: NodeConfig[],
  index: Map<string, Set<string>>,
  allowGlobal: boolean,
): string[] {
  if (!configs.length) return [];
  const picked = scopeAccountKeys(account).map((key) => index.get(key)).find((ids) => ids !== undefined);
  if (!picked?.size) return [];
  return configs
    .filter((c) => c.enabled && (allowGlobal || !c.fleetGlobal) && c.protocol === account.protocol && picked.has(c.id))
    .map((c) => c.id);
}

export function assignedConfigsOnNode(
  account: { id: string; protocol: string } & ScopeAccountRef,
  node: { id: string; uuid?: string },
): string[] {
  return configIdsForNode(account, nodeCustomConfigs(node), accountConfigIndex(), false);
}
