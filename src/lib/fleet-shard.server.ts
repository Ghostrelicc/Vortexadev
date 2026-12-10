// Phase 5 — deterministic node ownership sharding (addendum item B).
//
// One worker holding 1,000 outbound WebSockets *and* consuming BullMQ is a lot
// for a single process, so at some point node ownership has to be split across
// worker replicas. Per the addendum this is NOT built out until the connection
// count on one worker is measured to be a problem — but the SHARDING KEY is
// decided now, so node IDs are assigned deterministically from day one and
// turning sharding on later needs no re-keying and no migration.
//
// Key: FNV-1a over the nodeId string, modulo PANEL_WORKER_SHARDS.
//   • Stable — depends only on the node's own id, never on fleet size or on
//     who is currently alive, so two workers never disagree about ownership.
//   • Uniform enough for opaque ids (uuid / slug) at fleet scale.
//   • Cheap — no hashing library, no Redis round-trip on the hot path.
//
// Defaults: PANEL_WORKER_SHARDS=1 and PANEL_WORKER_INDEX=0, i.e. one worker
// owns everything and ownsNode() is unconditionally true. That is exactly the
// behaviour before this file existed.
//
// The Redis ownership registry (a dead worker's shard being adopted by a live
// one) is deliberately NOT implemented here: it needs a lease/TTL heartbeat and
// a rebalance protocol, and building it before the single-worker ceiling is
// measured would be speculative. `shardRegistryPlan()` documents the intended
// shape so whoever picks it up does not have to re-derive it.

import { isWorker, role } from "@/lib/runtime-flags.server";

function envInt(name: string, dflt: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
}

export function shardCount(): number {
  return Math.max(1, envInt("PANEL_WORKER_SHARDS", 1));
}

export function shardIndex(): number {
  const raw = Number(process.env["PANEL_WORKER_INDEX"] ?? 0);
  const idx = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
  return idx % shardCount();
}

/** FNV-1a, 32-bit. Deterministic across processes, versions and restarts. */
export function shardFor(nodeId: string, shards = shardCount()): number {
  let h = 0x811c9dc5;
  const s = String(nodeId ?? "");
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % Math.max(1, shards);
}

/**
 * Should THIS process hold the stateful connection to `nodeId`?
 *
 * Two independent gates:
 *   1. Role — only a worker (or a single-process ROLE=all install) owns
 *      node-agent sockets at all. A web replica always answers false.
 *   2. Shard — with PANEL_WORKER_SHARDS > 1, each worker takes its slice.
 */
export function ownsNode(nodeId: string): boolean {
  if (!isWorker()) return false;
  const shards = shardCount();
  if (shards <= 1) return true;
  return shardFor(nodeId, shards) === shardIndex();
}

/** Diagnostics for /api/health and the ops docs. */
export function shardInfo() {
  return {
    role: role(),
    ownsSockets: isWorker(),
    shards: shardCount(),
    index: shardIndex(),
  };
}

/** The registry design, recorded so it isn't re-invented under pressure. */
export const shardRegistryPlan = `
When one worker's WS connection count becomes the measured bottleneck:
  1. Each worker registers  fleet:shard:<index> -> workerId  with PX ~15s and
     re-registers every ~5s (a lease, not a lock).
  2. On every fleet-sync tick a worker also claims any shard whose lease key is
     missing, up to a configured max, so a dead worker's nodes are adopted
     within one lease TTL instead of going dark.
  3. Ownership is still computed by shardFor(nodeId) — the lease only decides
     WHICH shard indices this process is currently responsible for, so nodes
     never need re-keying and a rebalance moves whole shards, not individuals.
  4. connectToNodeAgent() closes sockets for shards it has lost, which is why
     ownsNode() is consulted on every reconnect attempt, not just at boot.
`.trim();
