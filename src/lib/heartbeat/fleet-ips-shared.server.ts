// Phase 5 — fleet-wide IP registry as SHARED state (addendum item A).
//
// The account-wide IP cap ("50 devices on node A + 10 on node B against a cap
// of 60") is a property of the ACCOUNT, so the decision needs every node's
// report in one place. Until now that "one place" was a process-local Map,
// which pinned the entire fleet's heartbeat throughput to a single Node.js
// process: at 1,000 nodes beating every 3-4s that is 250-330 req/s that could
// never be load-balanced.
//
// This module moves the registry into Redis so N heartbeat-handling replicas
// share one view:
//
//   fleet:ipz:<user>    ZSET   member `<ip>\x01<nodeId>\x01<plane>` scored by
//                              lastSeen(ms). Eviction is ZREMRANGEBYSCORE, not
//                              an application-level loop.
//   fleet:ipc:<user>    HASH   `<ip>\x01<nodeId>` -> live tunnel count.
//   fleet:ipu           ZSET   user -> lastSeen(ms). Index of accounts with any
//                              live device, so a replica can refresh the users
//                              it did not itself receive a report for without
//                              SCANning a 100k-key space.
//
// The merge is a single Lua script per (user, plane) so the retract-then-add
// sequence — the part that genuinely required single-process affinity — is
// atomic across replicas: no interleaved report can observe a half-applied
// snapshot and mistakenly conclude an account is under (or over) its cap.
//
// Redis is OPTIONAL by construction, exactly like every other Phase 2 module.
// With no Redis configured, every export here no-ops and
// ip-enforcement.server.ts keeps using its in-process Map with byte-identical
// behaviour — which is the correct answer for a single-instance install.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { redis, redisReady } from "@/lib/redis.server";

export const SEP = "\u0001";

/** Row shape used by the local mirror (matches state.server.ts's __fleetIps). */
export interface FleetIpRow {
  at: number;
  nodes: Record<string, number>;
  conns?: Record<string, number>;
  planes?: Record<string, number>;
  bytes?: Record<string, { up?: number; down?: number }>;
}
export type FleetIpTable = Record<string, FleetIpRow>;

export const USER_INDEX_KEY = "fleet:ipu";
const zKey = (user: string) => `fleet:ipz:${user}`;
const cKey = (user: string) => `fleet:ipc:${user}`;

/** True when the registry is shared and therefore safe to run on N replicas. */
export function sharedFleetIpsEnabled(): boolean {
  if (process.env.PANEL_FLEET_IPS_REDIS === "0") return false;
  return redisReady();
}

// ── the atomic merge ─────────────────────────────────────────────────────
//
// KEYS[1] zset, KEYS[2] conns hash, KEYS[3] user index
// ARGV[1] now(ms)  ARGV[2] windowMs  ARGV[3] planeKey `<nodeId>\x01<plane>`
// ARGV[4] user     ARGV[5..] alternating member, conns
//
// Returns { liveMembersWithScores, connsHash } — the authoritative post-merge
// view, so the caller never has to read-back non-atomically.
const MERGE_LUA = `
local now    = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local plane  = ARGV[3]
local user   = ARGV[4]
local cutoff = now - window

-- 1. TTL eviction, in Redis rather than in an application loop.
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', cutoff)

-- 2. Which members does this plane claim right now?
local incoming = {}
for i = 5, #ARGV, 2 do incoming[ARGV[i]] = ARGV[i + 1] end

-- 3. Subtractive pass, scoped to THIS plane only: a plane may retract only
--    what it itself last contributed (the xray/ssh flap fix, preserved).
local existing = redis.call('ZRANGE', KEYS[1], 0, -1)
for _, m in ipairs(existing) do
  local sep1 = string.find(m, '\\1', 1, true)
  if sep1 then
    local suffix = string.sub(m, sep1 + 1)
    if suffix == plane and incoming[m] == nil then
      redis.call('ZREM', KEYS[1], m)
    end
  end
end

-- 4. Additive pass.
for m, n in pairs(incoming) do
  redis.call('ZADD', KEYS[1], now, m)
  local sep1 = string.find(m, '\\1', 1, true)
  local sep2 = string.find(m, '\\1', sep1 + 1, true)
  local ipnode = string.sub(m, 1, (sep2 or 0) - 1)
  redis.call('HSET', KEYS[2], ipnode, n)
end

-- 5. Housekeeping: drop empty accounts, keep the index current, bound memory
--    with a TTL far longer than the window (a crashed replica cannot leak).
local live = redis.call('ZRANGEBYSCORE', KEYS[1], cutoff, '+inf', 'WITHSCORES')
if #live == 0 then
  redis.call('DEL', KEYS[1], KEYS[2])
  redis.call('ZREM', KEYS[3], user)
  return { {}, {} }
end
redis.call('ZADD', KEYS[3], now, user)
redis.call('PEXPIRE', KEYS[1], window * 20)
redis.call('PEXPIRE', KEYS[2], window * 20)
return { live, redis.call('HGETALL', KEYS[2]) }
`;

let shaCache: string | null = null;
async function evalMerge(client: any, keys: string[], args: (string | number)[]): Promise<any> {
  try {
    if (!shaCache) shaCache = await client.script("LOAD", MERGE_LUA);
    return await client.evalsha(shaCache, keys.length, ...keys, ...args);
  } catch (e) {
    // NOSCRIPT after a Redis restart / SCRIPT FLUSH — reload once and retry.
    if (String((e as Error).message).includes("NOSCRIPT")) {
      shaCache = null;
      shaCache = await client.script("LOAD", MERGE_LUA);
      return await client.evalsha(shaCache, keys.length, ...keys, ...args);
    }
    throw e;
  }
}

/** Rebuild the local row table for one user from the script's return value. */
export function tableFromLive(live: string[], connsFlat: string[], windowMs: number): FleetIpTable {
  const conns: Record<string, number> = {};
  const measurements: Record<string, { up?: number; down?: number }> = {};
  for (let i = 0; i < connsFlat.length; i += 2) {
    const key = String(connsFlat[i]);
    const raw = String(connsFlat[i + 1]);
    let value: { conns?: number; up?: number; down?: number } = {};
    try { value = raw.startsWith("{") ? JSON.parse(raw) : { conns: Number(raw) }; } catch { /* older or invalid row */ }
    conns[key] = Math.max(1, Number(value.conns) || 1);
    measurements[key] = {
      ...(typeof value.up === "number" && Number.isFinite(value.up) && value.up >= 0 ? { up: value.up } : {}),
      ...(typeof value.down === "number" && Number.isFinite(value.down) && value.down >= 0 ? { down: value.down } : {}),
    };
  }
  const table: FleetIpTable = {};
  for (let i = 0; i < live.length; i += 2) {
    const member = String(live[i]);
    const at = Number(live[i + 1]) || 0;
    const [ip, nodeId, plane] = member.split(SEP);
    if (!ip || !nodeId) continue;
    const row = (table[ip] ??= { at: 0, nodes: {}, conns: {}, planes: {} });
    row.at = Math.max(row.at, at);
    row.nodes[nodeId] = Math.max(row.nodes[nodeId] ?? 0, at);
    const counts = row.conns ??= {};
    counts[nodeId] = conns[`${ip}${SEP}${nodeId}`] ?? 1;
    const measured = measurements[`${ip}${SEP}${nodeId}`];
    if (measured && (measured.up !== undefined || measured.down !== undefined)) (row.bytes ??= {})[nodeId] = measured;
    if (plane) {
      const planes = row.planes ??= {};
      planes[plane] = Math.max(Number(planes[plane] ?? 0), at);
    }
  }
  void windowMs;
  return table;
}

export interface MergeInput {
  nodeId: string;
  plane: string;
  /** user -> ip -> live tunnel count on this node. */
  snapshot: Map<string, Map<string, number>>;
  /** Users this node previously reported on this plane but no longer does.
   *  They still need a merge call so their retraction is applied. */
  retracted: string[];
  now: number;
  windowMs: number;
  bytes?: Record<string, Record<string, { up?: number; down?: number }>>;
}

/**
 * Push one node/plane report into the shared registry and return the
 * authoritative post-merge table for every user it touched.
 *
 * Resolves to null when Redis is unavailable, which is the caller's signal to
 * keep trusting its in-process map.
 */
export async function mergeSharedFleetIps(
  input: MergeInput,
): Promise<Map<string, FleetIpTable> | null> {
  const client = redis();
  if (!client || !sharedFleetIpsEnabled()) return null;
  const planeKey = `${input.nodeId}${SEP}${input.plane}`;
  const users = new Set<string>([...input.snapshot.keys(), ...input.retracted]);
  if (!users.size) return new Map();

  const out = new Map<string, FleetIpTable>();
  const list = Array.from(users);
  // Chunked so a node reporting thousands of users can't build one giant
  // pipeline (and so a partial failure only loses part of one beat).
  for (let i = 0; i < list.length; i += 200) {
    const chunk = list.slice(i, i + 200);
    const results = await Promise.all(
      chunk.map(async (user) => {
        const args: (string | number)[] = [input.now, input.windowMs, planeKey, user];
        for (const [ip, n] of input.snapshot.get(user) ?? []) {
          args.push(`${ip}${SEP}${input.nodeId}${SEP}${input.plane}`, JSON.stringify({ conns: Math.max(1, n), ...input.bytes?.[user]?.[ip] }));
        }
        try {
          const res = await evalMerge(client, [zKey(user), cKey(user), USER_INDEX_KEY], args);
          return [user, res] as const;
        } catch {
          return [user, null] as const;
        }
      }),
    );
    for (const [user, res] of results) {
      if (!res) continue;
      out.set(user, tableFromLive(res[0] ?? [], res[1] ?? [], input.windowMs));
    }
  }
  return out;
}

/**
 * Pull the accounts this replica did NOT receive a report for — the ones whose
 * devices are attached to nodes heartbeating into a different replica. Bounded
 * by the live-user index, so cost scales with ONLINE accounts, not with the
 * 100k-row user table.
 */
export async function readSharedFleetIps(
  now: number,
  windowMs: number,
  limit = 5_000,
): Promise<Map<string, FleetIpTable> | null> {
  const client = redis();
  if (!client || !sharedFleetIpsEnabled()) return null;
  const cutoff = now - windowMs;
  try {
    await client.zremrangebyscore(USER_INDEX_KEY, "-inf", now - windowMs * 20);
    const users: string[] = await client.zrangebyscore(
      USER_INDEX_KEY,
      cutoff,
      "+inf",
      "LIMIT",
      0,
      limit,
    );
    if (!users.length) return new Map();
    const pipe = client.pipeline();
    for (const u of users) {
      pipe.zrangebyscore(zKey(u), cutoff, "+inf", "WITHSCORES");
      pipe.hgetall(cKey(u));
    }
    const res: Array<[Error | null, any]> = await pipe.exec();
    const out = new Map<string, FleetIpTable>();
    users.forEach((user, idx) => {
      const live = res[idx * 2]?.[1] as string[] | undefined;
      const connsObj = (res[idx * 2 + 1]?.[1] ?? {}) as Record<string, string>;
      const flat: string[] = [];
      for (const [k, v] of Object.entries(connsObj)) flat.push(k, v);
      const table = tableFromLive(live ?? [], flat, windowMs);
      if (Object.keys(table).length) out.set(user, table);
    });
    return out;
  } catch {
    return null;
  }
}

/** Drop one device everywhere (admin "kick device", account purge). */
export async function forgetSharedFleetIp(user: string, ip: string): Promise<void> {
  const client = redis();
  if (!client || !sharedFleetIpsEnabled()) return;
  try {
    const members: string[] = await client.zrange(zKey(user), 0, -1);
    const doomed = members.filter((m) => m.startsWith(`${ip}${SEP}`));
    if (doomed.length) await client.zrem(zKey(user), ...doomed);
    const fields: string[] = Object.keys((await client.hgetall(cKey(user))) ?? {}).filter((f) =>
      f.startsWith(`${ip}${SEP}`),
    );
    if (fields.length) await client.hdel(cKey(user), ...fields);
  } catch {
    /* best effort — the TTL sweep collects it anyway */
  }
}
