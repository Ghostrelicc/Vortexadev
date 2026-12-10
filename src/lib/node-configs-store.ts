import { useSyncExternalStore } from "react";
import { normalizeConfig, type NodeConfig } from "./node-configs";

export const NODE_CONFIGS_KV = "nodeConfigs.v1";
export const ACCOUNT_CONFIGS_KV = "accountConfigs.v1";
const LOCAL_CFG = "grvpn.nodeConfigs.v1";
const LOCAL_ACC = "grvpn.accountConfigs.v1";
const EVT = "grvpn:node-configs";

type CfgStore = Record<string, NodeConfig[]>;
type AccStore = Record<string, string[]>;

let version = 0;

function readJson<T>(key: string): T | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

const localWrites = new Map<string, number>();
const pendingWrites = new Set<string>();

function writeJson(key: string, v: unknown, local = true) {
  const serialized = JSON.stringify(v);
  if (local) localWrites.set(key, (localWrites.get(key) ?? 0) + 1);
  try {
    if (localStorage.getItem(key) === serialized) return;
    localStorage.setItem(key, serialized);
  } catch {
    return;
  }
  version++;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(EVT));
}

function cleanCfg(v: unknown): CfgStore {
  const out: CfgStore = {};
  if (!v || typeof v !== "object") return out;
  for (const [nodeId, rows] of Object.entries(v as Record<string, unknown>)) {
    if (!Array.isArray(rows)) continue;
    out[nodeId] = rows.map((r) => normalizeConfig(nodeId, r as Partial<NodeConfig>)).filter((x): x is NodeConfig => !!x);
  }
  return out;
}

function cleanAcc(v: unknown): AccStore {
  const out: AccStore = {};
  if (!v || typeof v !== "object") return out;
  for (const [k, ids] of Object.entries(v as Record<string, unknown>)) {
    if (Array.isArray(ids)) out[k] = [...new Set(ids.map(String).filter(Boolean))];
  }
  return out;
}

let hydrated = false;
let hydration: Promise<void> | undefined;
export function hydrateNodeConfigs(force = false) {
  if (typeof window === "undefined") return Promise.resolve();
  if (hydration) return hydration;
  if (hydrated && !force) return Promise.resolve();
  const revisions = new Map(localWrites);
  hydration = (async () => {
    try {
      const { kvGet } = await import("./panel-kv");
      const [c, a] = await Promise.all([kvGet<CfgStore>(NODE_CONFIGS_KV), kvGet<AccStore>(ACCOUNT_CONFIGS_KV)]);
      const unchanged = (key: string) => !pendingWrites.has(key) && (localWrites.get(key) ?? 0) === (revisions.get(key) ?? 0);
      if (c && typeof c === "object" && unchanged(LOCAL_CFG)) writeJson(LOCAL_CFG, cleanCfg(c), false);
      if (a && typeof a === "object" && unchanged(LOCAL_ACC)) writeJson(LOCAL_ACC, cleanAcc(a), false);
      hydrated = Boolean(c && a);
    } catch {
      return;
    }
  })().finally(() => { hydration = undefined; });
  return hydration;
}
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  void hydrateNodeConfigs();
  window.addEventListener("focus", () => void hydrateNodeConfigs(true));
  window.addEventListener("pageshow", () => void hydrateNodeConfigs(true));
  window.setInterval(() => void hydrateNodeConfigs(true), 30_000);
}

export function allNodeConfigs(): CfgStore {
  return cleanCfg(readJson(LOCAL_CFG));
}

export function listNodeConfigs(nodeId: string): NodeConfig[] {
  return allNodeConfigs()[nodeId] ?? [];
}

export function findNodeConfig(id: string): NodeConfig | undefined {
  for (const rows of Object.values(allNodeConfigs())) {
    const hit = rows.find((r) => r.id === id);
    if (hit) return hit;
  }
  return undefined;
}

async function pushNode(nodeId: string, rows: NodeConfig[]) {
  pendingWrites.add(LOCAL_CFG);
  const { kvPatch } = await import("./panel-kv");
  const ok = await kvPatch(NODE_CONFIGS_KV, { [nodeId]: rows });
  if (ok !== null) pendingWrites.delete(LOCAL_CFG);
  return ok !== null;
}

export async function saveNodeConfig(cfg: NodeConfig): Promise<boolean> {
  const all = allNodeConfigs();
  const rows = (all[cfg.nodeId] ?? []).filter((r) => r.id !== cfg.id);
  const existing = (all[cfg.nodeId] ?? []).findIndex((r) => r.id === cfg.id);
  const next = { ...cfg, updatedAt: Date.now() };
  if (existing >= 0) rows.splice(existing, 0, next);
  else rows.push(next);
  all[cfg.nodeId] = rows;
  writeJson(LOCAL_CFG, all);
  return pushNode(cfg.nodeId, rows);
}

export async function deleteNodeConfig(nodeId: string, id: string): Promise<boolean> {
  const all = allNodeConfigs();
  all[nodeId] = (all[nodeId] ?? []).filter((r) => r.id !== id);
  writeJson(LOCAL_CFG, all);
  const acc = accountConfigMap();
  const patch: Record<string, string[]> = {};
  for (const [aid, ids] of Object.entries(acc)) {
    if (ids.includes(id)) {
      acc[aid] = ids.filter((x) => x !== id);
      patch[aid] = acc[aid];
    }
  }
  writeJson(LOCAL_ACC, acc);
  const { kvPatch } = await import("./panel-kv");
  if (Object.keys(patch).length) await kvPatch(ACCOUNT_CONFIGS_KV, patch);
  return pushNode(nodeId, all[nodeId]);
}

export function accountConfigMap(): AccStore {
  return cleanAcc(readJson(LOCAL_ACC));
}

export function accountConfigIds(accountId: string): string[] {
  return accountConfigMap()[accountId] ?? [];
}

export function accountsUsingConfig(id: string): string[] {
  return Object.entries(accountConfigMap())
    .filter(([, ids]) => ids.includes(id))
    .map(([aid]) => aid);
}

export async function setAccountConfigIds(accountId: string, ids: string[]): Promise<boolean> {
  pendingWrites.add(LOCAL_ACC);
  const acc = accountConfigMap();
  const clean = [...new Set(ids.filter(Boolean))];
  acc[accountId] = clean;
  writeJson(LOCAL_ACC, acc);
  const { kvPatch } = await import("./panel-kv");
  for (let i = 0; i < 3; i++) {
    if ((await kvPatch(ACCOUNT_CONFIGS_KV, { [accountId]: clean })) !== null) {
      pendingWrites.delete(LOCAL_ACC);
      return true;
    }
  }
  return false;
}

function subscribe(fn: () => void) {
  if (typeof window === "undefined") return () => {};
  const h = () => fn();
  const storage = () => { version++; fn(); };
  window.addEventListener(EVT, h);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(EVT, h);
    window.removeEventListener("storage", storage);
  };
}

export function useNodeConfigsVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => 0);
}
