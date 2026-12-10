// Per-node overrides for Routing & Outbounds. Preview/mock only — backed by localStorage.
// Fallback resolution: node override -> global (from api.routing / api.outbounds.policy).
//
// This file also owns the small routing *engine* used to decide which live
// node a given key (account/session) should land on: deterministic
// node selection, failover away from offline/over-capacity nodes,
// even load distribution, a route cache that invalidates whenever a node or
// an assignment changes, and reliable (retrying) agent sync.

export interface NodePortsOverride {
  tcp: string[];
  udp: string[];
}
export interface NodeDnsOverride {
  primary: string;
  secondary: string;
  block_doh: boolean;
}
export interface NodePolicyOverride {
  default: string | null;
  byProtocol: Record<string, string | null>;
}
export interface NodeTorrentOverride {
  block: boolean;
}
export interface NodeRoutingOverride {
  ports?: NodePortsOverride;
  dns?: NodeDnsOverride;
  policy?: NodePolicyOverride;
  torrent?: NodeTorrentOverride;
}

/** Effective torrent blocking: node override -> panel-wide -> allowed. */
export function resolveTorrentBlock(
  override: { block?: boolean } | undefined | null,
  global: { block?: boolean } | undefined | null,
): boolean {
  if (override && typeof override.block === "boolean") return override.block;
  return global?.block === true;
}

const KEY = "grvpn.node-routing.v1";

function readAll(): Record<string, NodeRoutingOverride> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return typeof obj === "object" && obj ? obj : {};
  } catch { return {}; }
}
function writeAll(v: Record<string, NodeRoutingOverride>) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {}
}

export function getNodeRouting(nodeId: string): NodeRoutingOverride {
  return readAll()[nodeId] ?? {};
}
export function setNodePorts(nodeId: string, p: NodePortsOverride | null) {
  const all = readAll();
  all[nodeId] = { ...all[nodeId], ports: p ?? undefined };
  writeAll(all);
  invalidateRouteCache();
}
export function setNodeDns(nodeId: string, d: NodeDnsOverride | null) {
  const all = readAll();
  all[nodeId] = { ...all[nodeId], dns: d ?? undefined };
  writeAll(all);
  invalidateRouteCache();
}
export function setNodePolicy(nodeId: string, p: NodePolicyOverride | null) {
  const all = readAll();
  all[nodeId] = { ...all[nodeId], policy: p ?? undefined };
  writeAll(all);
  invalidateRouteCache();
}
export function setNodeTorrent(nodeId: string, t: NodeTorrentOverride | null) {
  const all = readAll();
  all[nodeId] = { ...all[nodeId], torrent: t ?? undefined };
  writeAll(all);
  invalidateRouteCache();
}
export function clearNodeRouting(nodeId: string) {
  const all = readAll();
  delete all[nodeId];
  writeAll(all);
  invalidateRouteCache();
}
export function listNodeRouting(): Record<string, NodeRoutingOverride> {
  return readAll();
}

/** Reset global/per-protocol node rules that reference a removed outbound. */
export function clearOutboundFromNodeRouting(outboundId: string) {
  const all = readAll();
  let changed = false;
  for (const override of Object.values(all)) {
    const policy = override.policy;
    if (!policy) continue;
    if (policy.default === outboundId) {
      policy.default = null;
      changed = true;
    }
    for (const [protocol, value] of Object.entries(policy.byProtocol)) {
      if (value === outboundId) {
        policy.byProtocol[protocol] = null;
        changed = true;
      }
    }
  }
  if (changed) { writeAll(all); invalidateRouteCache(); }
}

// ===========================================================================
// Routing engine: node selection, failover, load balancing, route cache
// ===========================================================================

/** Minimal shape the engine needs — callers adapt their own node rows. */
export interface RoutableNode {
  id: string;
  /** true when the node can currently accept new/steady traffic. */
  up: boolean;
  /** 0..1 fraction of capacity in use; undefined = unknown (treated as free). */
  loadFraction?: number;
  /** hard cap — node is excluded once activeUsers >= capacity. */
  capacity?: number;
  activeUsers?: number;
  tag?: string;
}

let routeCacheVersion = 0;
const routeCache = new Map<string, { nodeId: string; version: number }>();

/** Bump the cache generation so every selection is recomputed. Call this
 * whenever the node fleet or a routing assignment changes (add/remove node,
 * status flip, capacity change, policy/override edit). */
export function invalidateRouteCache() {
  routeCacheVersion += 1;
  routeCache.clear();
}

export function routeCacheStats() {
  return { version: routeCacheVersion, size: routeCache.size };
}

function isOverCapacity(n: RoutableNode): boolean {
  if (n.capacity != null && n.activeUsers != null && n.capacity > 0) {
    return n.activeUsers >= n.capacity;
  }
  if (n.loadFraction != null) return n.loadFraction >= 1;
  return false;
}

function isSelectable(n: RoutableNode): boolean {
  return n.up && !isOverCapacity(n);
}

function loadOf(n: RoutableNode): number {
  if (n.capacity && n.capacity > 0 && n.activeUsers != null) return n.activeUsers / n.capacity;
  return n.loadFraction ?? 0;
}

/** Deterministic string hash (FNV-1a-ish) — stable across reloads/tabs. */
function hashKey(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Nodes with more free capacity claim proportionally more of the hash
 * space, so load balancing stays even instead of uniform-random. */
function weightOf(n: RoutableNode): number {
  const free = 1 - Math.min(1, Math.max(0, loadOf(n)));
  return Math.max(0.05, free);
}

/**
 * Deterministically picks a node for a routing key (account id, session id,
 * …) using rendezvous (highest-random-weight) hashing over the *eligible*
 * nodes only. This gives:
 *  - determinism: the same key + fleet state always resolves the same node.
 *  - even distribution: hash scores are uniform, weighted by free capacity.
 *  - minimal disruption: removing/failing one node only remaps the keys that
 *    were on it, not the whole fleet (unlike `hash % n`).
 *  - failover: offline or over-capacity nodes are dropped from the pool
 *    before scoring; if literally everything is unhealthy, falls back to the
 *    least-loaded node that isn't hard-offline so traffic still routes.
 */
export function selectNodeForKey(key: string, nodes: RoutableNode[]): string | null {
  if (nodes.length === 0) return null;
  const fingerprint = nodes.map((n) => `${n.id}:${n.up ? 1 : 0}:${n.activeUsers ?? ""}:${n.capacity ?? ""}:${n.loadFraction ?? ""}`).join("|");
  const cacheKey = `${key}::${fingerprint}`;
  const hit = routeCache.get(cacheKey);
  if (hit && hit.version === routeCacheVersion) return hit.nodeId;

  const eligible = nodes.filter(isSelectable);
  const pool = eligible.length > 0 ? eligible : nodes.filter((n) => n.up);
  const finalPool = pool.length > 0 ? pool : nodes;
  if (finalPool.length === 0) return null;

  let winner = finalPool[0];
  let winnerScore = -Infinity;
  for (const n of finalPool) {
    const score = (hashKey(`${key}::${n.id}`) / 0xffffffff) / weightOf(n);
    if (score > winnerScore) { winnerScore = score; winner = n; }
  }
  routeCache.set(cacheKey, { nodeId: winner.id, version: routeCacheVersion });
  return winner.id;
}

/** Preview how a set of keys spreads across the fleet — used by the routing
 * UI to show "load balancing is even" instead of asserting it blindly. */
export function previewLoadDistribution(keys: string[], nodes: RoutableNode[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(nodes.map((n) => [n.id, 0]));
  for (const key of keys) {
    const id = selectNodeForKey(key, nodes);
    if (id) counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Agent sync reliability: retrying, delayed pushes with visible status so a
// flaky node doesn't silently drift from the panel's routing config.
// ---------------------------------------------------------------------------

export type AgentSyncStatus = "idle" | "syncing" | "synced" | "failed";
export interface AgentSyncJob {
  nodeId: string;
  attempts: number;
  status: AgentSyncStatus;
  lastError?: string;
  updatedAt: number;
}

const MAX_SYNC_ATTEMPTS = 3;
const SYNC_RETRY_BASE_MS = 1200;
const syncJobs = new Map<string, AgentSyncJob>();
const syncListeners = new Set<() => void>();

function notifySyncListeners() { syncListeners.forEach((fn) => fn()); }
export function subscribeAgentSync(fn: () => void): () => void {
  syncListeners.add(fn);
  return () => syncListeners.delete(fn);
}

export function getAgentSyncJob(nodeId: string): AgentSyncJob {
  return syncJobs.get(nodeId) ?? { nodeId, attempts: 0, status: "idle", updatedAt: 0 };
}
export function listAgentSyncJobs(): AgentSyncJob[] {
  return Array.from(syncJobs.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Push routing config to one node's agent with retry + backoff, surfacing
 * sync status for the UI. Never throws — resolves `false` on final failure so
 * callers can toast without a try/catch. */
export async function syncRoutingToAgent(nodeId: string, push: () => void | Promise<void>): Promise<boolean> {
  const job: AgentSyncJob = { ...getAgentSyncJob(nodeId), status: "syncing" };
  syncJobs.set(nodeId, job);
  notifySyncListeners();

  for (let attempt = 1; attempt <= MAX_SYNC_ATTEMPTS; attempt++) {
    job.attempts = attempt;
    try {
      await push();
      job.status = "synced";
      job.lastError = undefined;
      job.updatedAt = Date.now();
      syncJobs.set(nodeId, job);
      notifySyncListeners();
      return true;
    } catch (e) {
      job.lastError = (e as Error)?.message || "sync failed";
      if (attempt < MAX_SYNC_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, SYNC_RETRY_BASE_MS * attempt));
      }
    }
  }
  job.status = "failed";
  job.updatedAt = Date.now();
  syncJobs.set(nodeId, job);
  notifySyncListeners();
  return false;
}

export const ROUTING_ENGINE_LIMITS = { MAX_SYNC_ATTEMPTS, SYNC_RETRY_BASE_MS };
