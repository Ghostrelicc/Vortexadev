import { useSyncExternalStore } from "react";
import { effectiveNodeConfigs, GLOBAL_CONFIG_SCOPE, normalizeConfig, redactProfileSecrets, type NodeConfig } from "./node-configs";
import { scopeAccountKeys, type ScopeAccountRef } from "./account-scope-match";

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
const pendingWrites = new Map<string, Map<string, unknown>>();
const queues = new Map<string, Promise<boolean>>();

function withPending<T extends Record<string, unknown>>(localKey: string, saved: T): T {
  const merged: Record<string, unknown> = { ...saved };
  for (const [key, value] of pendingWrites.get(localKey) ?? []) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return merged as T;
}

function persistMap(localKey: string, remoteKey: string, patch: Record<string, unknown>, remove: string[] = []) {
  const pending = pendingWrites.get(localKey) ?? new Map<string, unknown>();
  for (const key of remove) pending.set(key, null);
  for (const [key, value] of Object.entries(patch)) pending.set(key, value);
  pendingWrites.set(localKey, pending);
  const run = async () => {
    const attempted = new Map(pending);
    if (!attempted.size) return true;
    const entries = Object.fromEntries([...attempted].filter(([, value]) => value !== null));
    const removals = [...attempted].filter(([, value]) => value === null).map(([key]) => key);
    const { kvPatch } = await import("./panel-kv");
    let merged: Record<string, unknown> | null = null;
    for (let attempt = 0; attempt < 3 && merged === null; attempt++) {
      merged = await kvPatch(remoteKey, entries, removals);
    }
    if (!merged) return false;
    for (const [key, value] of attempted) {
      if (pending.get(key) === value) pending.delete(key);
    }
    const committed = withPending(localKey, merged);
    writeJson(localKey, localKey === LOCAL_CFG ? redactProfileSecrets(committed) : committed, false);
    return true;
  };
  const next = (queues.get(localKey) ?? Promise.resolve(true)).then(run, run);
  queues.set(localKey, next);
  return next;
}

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
      const unchanged = (key: string) => (localWrites.get(key) ?? 0) === (revisions.get(key) ?? 0);
      if (c && typeof c === "object" && unchanged(LOCAL_CFG)) writeJson(LOCAL_CFG, redactProfileSecrets(withPending(LOCAL_CFG, cleanCfg(c))), false);
      if (a && typeof a === "object" && unchanged(LOCAL_ACC)) writeJson(LOCAL_ACC, withPending(LOCAL_ACC, cleanAcc(a)), false);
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

export function listNodeConfigs(nodeId: string, nodeUuid?: string): NodeConfig[] {
  const all = allNodeConfigs();
  return effectiveNodeConfigs(nodeId, all[nodeId] ?? [], all[GLOBAL_CONFIG_SCOPE] ?? [], nodeUuid);
}

export function ownNodeConfigs(nodeId: string): NodeConfig[] {
  return (allNodeConfigs()[nodeId] ?? []).filter((config) => !config.localOverrides?.length);
}

export async function resetNodeConfigOverrides(nodeId: string, id: string): Promise<boolean> {
  const all = allNodeConfigs();
  const rows = (all[nodeId] ?? []).filter((config) => config.id !== id || !config.localOverrides?.length);
  return pushNode(nodeId, rows);
}

export function findNodeConfig(id: string): NodeConfig | undefined {
  for (const rows of Object.values(allNodeConfigs())) {
    const hit = rows.find((r) => r.id === id);
    if (hit) return hit;
  }
  return undefined;
}

async function pushNode(nodeId: string, rows: NodeConfig[]) {
  return persistMap(LOCAL_CFG, NODE_CONFIGS_KV, { [nodeId]: rows });
}

export async function saveNodeConfig(cfg: NodeConfig): Promise<boolean> {
  return saveNodeConfigs([cfg]);
}

export async function saveNodeConfigs(configs: NodeConfig[]): Promise<boolean> {
  const all = allNodeConfigs();
  const patch: CfgStore = {};
  for (const cfg of configs) {
    const prior = all[cfg.nodeId] ?? [];
    const index = prior.findIndex((row) => row.id === cfg.id);
    const rows = prior.slice();
    const next = { ...cfg, updatedAt: Date.now() };
    if (index >= 0) rows[index] = next;
    else rows.push(next);
    all[cfg.nodeId] = patch[cfg.nodeId] = rows;
  }
  writeJson(LOCAL_CFG, redactProfileSecrets(all));
  return persistMap(LOCAL_CFG, NODE_CONFIGS_KV, patch);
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
  const affected = nodeId === GLOBAL_CONFIG_SCOPE
    ? Object.entries(all).filter(([scope, rows]) => scope !== nodeId && rows.some((row) => row.id === id && row.localOverrides?.length))
    : [];
  const configPatch = Object.fromEntries([
    [nodeId, all[nodeId]],
    ...affected.map(([scope, rows]) => [scope, rows.filter((row) => row.id !== id || !row.localOverrides?.length)]),
  ]);
  const saved = await persistMap(LOCAL_CFG, NODE_CONFIGS_KV, configPatch);
  if (!saved) return false;
  if (!Object.keys(patch).length) return true;
  writeJson(LOCAL_ACC, { ...accountConfigMap(), ...patch });
  return persistMap(LOCAL_ACC, ACCOUNT_CONFIGS_KV, patch);
}

export function accountConfigMap(): AccStore {
  return cleanAcc(readJson(LOCAL_ACC));
}

/** Resolve the map key for an account across its known identities. */
function findAccountKey(map: AccStore, account: string | ScopeAccountRef): string | undefined {
  for (const wanted of scopeAccountKeys(account)) {
    const hit = Object.keys(map).find((key) => key.trim().toLowerCase() === wanted);
    if (hit) return hit;
  }
  return undefined;
}

export function accountConfigIds(account: string | ScopeAccountRef): string[] {
  const map = accountConfigMap();
  const key = findAccountKey(map, account);
  return key ? map[key] ?? [] : [];
}

export function accountsUsingConfig(id: string): string[] {
  return Object.entries(accountConfigMap())
    .filter(([, ids]) => ids.includes(id))
    .map(([aid]) => aid);
}

export async function setAccountConfigIds(
  account: string | ScopeAccountRef,
  ids: string[],
): Promise<boolean> {
  const acc = accountConfigMap();
  const clean = [...new Set(ids.filter(Boolean))];
  // Keep one entry per account even when an older build stored the picks under
  // the account UUID while this save names the protocol-row id.
  const existing = findAccountKey(acc, account);
  const target = existing ?? (typeof account === "string"
    ? account.trim()
    : scopeAccountKeys(account)[0] ?? "");
  if (!target) return false;
  const removed: string[] = [];
  for (const wanted of scopeAccountKeys(account)) {
    const key = Object.keys(acc).find((k) => k.trim().toLowerCase() === wanted);
    if (key && key !== target) {
      delete acc[key];
      removed.push(key);
    }
  }
  acc[target] = clean;
  writeJson(LOCAL_ACC, acc);
  return persistMap(LOCAL_ACC, ACCOUNT_CONFIGS_KV, { [target]: clean }, removed);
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
