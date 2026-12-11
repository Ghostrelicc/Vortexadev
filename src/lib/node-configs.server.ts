import { kvGet } from "@/lib/panel-store.server";
import { normalizeConfig, type NodeConfig } from "@/lib/node-configs";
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
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => normalizeConfig(node.id, r as Partial<NodeConfig>))
    .filter((x): x is NodeConfig => !!x);
}

export function accountConfigIdsFor(account: string | ScopeAccountRef): string[] {
  const all = parse(kvGet("panel:kv:accountConfigs.v1"));
  for (const wanted of scopeAccountKeys(account)) {
    for (const [k, v] of Object.entries(all)) {
      if (k.trim().toLowerCase() === wanted && Array.isArray(v)) return v.map(String);
    }
  }
  return [];
}

/** Match actual node inbound eligibility, not just a dangling config ID. */
export function assignedConfigsOnNode(
  account: { id: string; protocol: string } & ScopeAccountRef,
  node: { id: string; uuid?: string },
): string[] {
  const picked = new Set(accountConfigIdsFor(account));
  return nodeCustomConfigs(node)
    .filter((c) => c.enabled && c.protocol === account.protocol && picked.has(c.id))
    .map((c) => c.id);
}
