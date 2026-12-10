import { readFleetSync } from "@/lib/fleet-sync.server";
import { readFleetIps, readIpStrikeBadges } from "@/lib/heartbeat/ip-enforcement.server";
import { canonicalNodeId } from "@/lib/heartbeat/node-alias.server";
import { archived, archivedByNode, beats, fleetIps, nodeEvents, nodeHourly, rev, userDaily, userSeries, userTotals, userTotalsByProto } from "@/lib/heartbeat/state.server";
import type { ArchivedUsage, Entry, NodeEvent } from "@/lib/heartbeat/types";
import { readNodeHourly, readRetiredHourly, readUserDaily, readUserSeries } from "@/lib/heartbeat/usage-hourly.server";
import { readArchivedByNode } from "@/lib/heartbeat/usage-ledger.server";
import { EVENTS_CAP } from "@/lib/heartbeat/util.server";
import { isWorker, queueEnabled } from "@/lib/runtime-flags.server";
import { redisGetJson, redisGetString, redisReady, redisSetJson, redisSetString } from "@/lib/redis.server";

// ─────────────────────────────────────────────────────────────────────────
// Who owns the fleet snapshot?
//
// The heavy snapshot is built from the in-process Maps (beats, userTotals, …)
// that ONLY the process running processBeat ever fills. When the queue is on,
// that is the worker; otherwise it is the single role=all process. A scaled
// ROLE=web replica never runs processBeat, so its Maps are empty and it must
// NOT build the snapshot locally — it serves the owner's mirror (see below).
export function ownsFeed(): boolean {
  return queueEnabled() ? isWorker() : true;
}

/** Reported by the health surface: "local" = this process built it from its own
 *  maps; "shared" = it will serve the owner's Redis mirror. */
export function feedSource(): "local" | "shared" {
  return !ownsFeed() && redisReady() ? "shared" : "local";
}

export function readNodeEvents(): NodeEvent[] {
  return nodeEvents.slice(-EVENTS_CAP);
}

/** A node with live users beats every ~5s, but SSH apps often authenticate,
 *  settle port-forwarding and then go quiet for a few seconds. Keep presence
 *  sticky for several missed samples so a successful login is not shown as
 *  offline/auth-failed after a 3 second polling gap. */
export const ONLINE_STALE_MS = 10_000; // aligned: users flip offline after 10 s of silence

export function readBeats(): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  const now = Date.now();
  for (const [k, v] of beats) {
    const fresh = now - Math.max(v.onlineAt ?? 0, v.lastSeenAt ?? 0) <= ONLINE_STALE_MS;
    out[k] = fresh
      ? v
      : { ...v, onlineUsers: [], sessions: [], vpnSessions: 0, userDelta: {}, nicIn: 0, nicOut: 0 };
  }
  return out;
}

/** Ledger key folded onto the node's canonical registry id.
 *
 *  A node that beat under its label AND under its uuid used to own two ledger
 *  rows carrying the SAME traffic; the account figure sums per node, so usage
 *  read double. Retired rows keep their suffix (they are a separate bucket). */
function ledgerKey(key: string): string {
  const raw = String(key ?? "");
  const cut = raw.indexOf("#");
  if (cut === -1) return canonicalNodeId(raw);
  return canonicalNodeId(raw.slice(0, cut)) + raw.slice(cut);
}

/** Cumulative per-user bytes, as measured by each node's Xray/SSH counters. */
export function readUserTotals(): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const [k, v] of userTotals) {
    const key = ledgerKey(k);
    const dst = (out[key] ??= {});
    // Same box, two names: the higher cumulative figure is the truth, never
    // the sum of both.
    for (const [user, bytes] of Object.entries(v)) {
      dst[user] = Math.max(dst[user] ?? 0, Number(bytes) || 0);
    }
  }
  return out;
}

/** Same as readUserTotals, but each value is split { xray, ssh, zivpn }. Powers
 *  a real protocol breakdown so an account provisioned on both Xray and SSH is
 *  no longer lumped entirely into whichever bucket its `protocol` field named.
 *  Empty when every agent is still on the legacy single-number wire format —
 *  call sites fall back to protoGroupOf() in that case. */
export function readUserTotalsByProto(): Record<
  string,
  Record<string, { xray: number; ssh: number; zivpn: number }>
> {
  const out: Record<string, Record<string, { xray: number; ssh: number; zivpn: number }>> = {};
  for (const [k, v] of userTotalsByProto) {
    const key = ledgerKey(k);
    const inner = (out[key] ??= {});
    for (const [u, p] of Object.entries(v)) {
      const cur = inner[u] ?? { xray: 0, ssh: 0, zivpn: 0 };
      inner[u] = {
        xray: Math.max(cur.xray, p.xray || 0),
        ssh: Math.max(cur.ssh, p.ssh || 0),
        zivpn: Math.max(cur.zivpn, p.zivpn || 0),
      };
    }
  }
  return out;
}

export function readArchivedUsage(): ArchivedUsage {
  return { ...archived };
}

// ─────────────────────────────────────────────────────────────────────────
// Memoised feed payload.
//
// Every open page reads this one endpoint. Building the body walks every map
// (beats, ledgers, series, hourly buckets) and serialises the lot, so ten tabs
// refreshing at once used to pay that cost ten times — the "request rush" when
// an admin opens the panel after leaving it closed. The snapshot only changes
// when a node pushes (rev bumps) or when the background worker ticks, so we
// build the JSON string once and hand the same bytes to every caller for a
// short window.
//
// This is the ONLY place the heavy fleet snapshot is built. Every caller
// (HTTP polling GET, WebSocket accept, broadcastWS) MUST go through
// getFeedSnapshot() so the rebuild cost stays O(1) per TTL window regardless
// of how many browser tabs are polling — NOT O(tabs × fleet size). Do not add
// a second "build the snapshot" path that bypasses payloadCache.
export const payloadCache = ((globalThis as any).__feedPayload ??= {
  rev: -1,
  at: 0,
  heavy: null,
}) as {
  rev: number;
  at: number;
  heavy: Record<string, unknown> | null;
};
/** Presence/status age on the worker's clock, so cap reuse well under a tick.
 *  Kept as the small-fleet base; payloadTtlMs() scales it up for big fleets. */
export const PAYLOAD_TTL_MS = 50; // base cadence for small fleets

// Rebuilding + serialising the whole snapshot is O(fleet). At a fixed 50 ms a
// 10 000-node fleet would rebuild ~20×/s and peg a core on JSON alone. Stretch
// the reuse window as the fleet grows so the rebuild RATE stays roughly flat:
// small fleets keep today's 50 ms snappiness; large fleets trade a little
// staleness (still sub-second — and presence/nodeStatus/syncedAt are re-read
// fresh on every call, never cached) for far less CPU. A rev bump still
// invalidates immediately, so genuinely new heartbeat data is never masked by
// the TTL. `beats.size` is the live node count on the owner; non-owners don't
// build here (they serve the shared mirror), so their empty Map is irrelevant.
export function payloadTtlMs(): number {
  const n = beats.size;
  if (n <= 200) return PAYLOAD_TTL_MS; // 50 ms
  if (n <= 1_000) return 100;
  if (n <= 3_000) return 200;
  if (n <= 6_000) return 350;
  return 500; // 10k nodes → heavy rebuild ≤ 2×/s
}





// --- Panel WebSocket Feed Gateway ---
//
// Pushes are coalesced into a 4 s window: every heartbeat used to rebuild AND
// re-serialise the whole fleet snapshot per node POST, then fan it out to every
// open tab. Now the data is prepared once per window (one snapshot build, one
// JSON.stringify), cached, and only then sent — so with 100 nodes beating every
// 5 s the browser receives one fully-prepared frame instead of ~20 partial ones.
export const wsSubs = new Set<any>();

export const WS_PUSH_WINDOW_MS = 4_000;

export const wsPush = ((globalThis as any).__feedWsPush ??= {
  lastAt: 0,
  timer: null,
  body: null,
  bodyRev: -1,
  bodyAt: 0,
}) as { lastAt: number; timer: any; body: string | null; bodyRev: number; bodyAt: number };

/** Serialised snapshot, rebuilt on a rev bump or after 1 s (live presence). */
export function preparedFeedBody(): string {
  const now = Date.now();
  if (wsPush.body != null && wsPush.bodyRev === rev.v && now - wsPush.bodyAt < 1_000) {
    return wsPush.body;
  }
  const body = JSON.stringify(getFeedSnapshot());
  wsPush.body = body;
  wsPush.bodyRev = rev.v;
  wsPush.bodyAt = now;
  return body;
}


export function sendPrepared(): void {
  wsPush.lastAt = Date.now();
  if (!wsSubs.size) return;
  const msg = preparedFeedBody();
  for (const ws of wsSubs) {
    try {
      if (ws.send) ws.send(msg);
      else if (ws.sendText) ws.sendText(msg);
    } catch {
      wsSubs.delete(ws);
    }
  }
}

/**
 * Request a push. Data is always taken from the prepared/cached snapshot at
 * flush time, never from the caller's payload, so a burst of heartbeats costs
 * one build + one serialisation per 4 s window.
 */
export function broadcastWS(_data?: unknown) {
  if (wsPush.timer) return;
  const wait = Math.max(0, WS_PUSH_WINDOW_MS - (Date.now() - wsPush.lastAt));
  if (wait === 0) { sendPrepared(); return; }
  wsPush.timer = setTimeout(() => {
    wsPush.timer = null;
    sendPrepared();
  }, wait);
  (wsPush.timer as { unref?: () => void }).unref?.();
}


/**
 * Single source of the fleet snapshot, shared by the polling GET handler, the
 * WebSocket accept handler and broadcastWS.
 *
 * The heavy half (beats, ledgers, series, hourly buckets) is memoised in
 * payloadCache for PAYLOAD_TTL_MS and invalidated immediately when rev.v
 * changes (a node heartbeat POST bumps it), so a rev bump is never masked by
 * the TTL. Presence/nodeStatus/syncedAt are re-read on every call so live
 * status stays live even while the cached body is reused.
 *
 * Sanity check: N polling tabs within one TTL window cost ONE rebuild, not N —
 * the endpoint is O(1)-ish per second instead of O(tabs × fleet size). Any
 * future caller must go through here rather than calling the read* helpers.
 */
export function getFeedSnapshot() {
  const now = Date.now();
  let heavy = payloadCache.heavy;
  if (!heavy || payloadCache.rev !== rev.v || now - payloadCache.at >= payloadTtlMs()) {
    heavy = {
      beats: readBeats(),
      userTotals: readUserTotals(),
      // Task 3: real per-protocol split from the agent. Empty for legacy
      // agents — the client falls back to the account.protocol heuristic.
      userTotalsByProto: readUserTotalsByProto(),
      userSeries: readUserSeries(),
      userDaily: readUserDaily(),
      fleetIps: readFleetIps(),
      // Per-account IP-strike badges (offending IP + remaining cooldown).
      ipStrikes: readIpStrikeBadges(),
      archived: readArchivedUsage(),
      // Same retired bytes, attributed to the node that carried them.
      archivedByNode: readArchivedByNode(),
      events: readNodeEvents(),
      nodeHourly: readNodeHourly(),
      // Task 4: shared retired-node hourly buckets, identical for every admin.
      retiredNodeHourly: readRetiredHourly(),
    };
    payloadCache.heavy = heavy;
    payloadCache.rev = rev.v;
    payloadCache.at = now;
  }
  // Background-synced truth: presence + node up/down computed by the panel
  // worker, not by the browser — always fresh, never cached.
  const sync = readFleetSync();
  return {
    rev: rev.v,
    ...heavy,
    presence: sync.presence,
    nodeStatus: sync.nodeStatus,
    syncedAt: sync.syncedAt,
    at: now,
  } as any;
}

// ─────────────────────────────────────────────────────────────────────────
// Shared feed mirror — the crux of horizontal scale.
//
// The heavy snapshot is built ONLY by the ingest owner (the worker when the
// queue is on, else the single role=all process): it is the only process whose
// beats/userTotals Maps are ever filled. A scaled ROLE=web replica (or a
// clustered web worker) has EMPTY Maps, so it must not build locally — it would
// serve a blank fleet. Instead the owner mirrors its already-prepared snapshot
// to Redis and replicas serve those bytes verbatim. Two keys:
//   panel:feed:body  — the full serialised snapshot (verbatim, via redisSetString)
//   panel:feed:light — {rev, presence, nodeStatus, syncedAt} for the cheap
//                      rev-unchanged poll reply, so a matching client rev never
//                      needs the whole body shipped.
// Everything here is best-effort and self-gated: a no-op unless this process
// owns the feed and Redis is up. Replicas fall back to the local build when the
// mirror is cold (Redis down / not yet warm), so the endpoint degrades to
// today's behaviour and never errors.
const SHARED_FEED_BODY_KEY = "panel:feed:body";
const SHARED_FEED_LIGHT_KEY = "panel:feed:light";
const SHARED_FEED_TTL_MS = 10_000; // replicas treat a missing key as "cold" → local fallback
const SHARED_FEED_MIN_INTERVAL_MS = 1_000; // hard publish cap, independent of fleet churn

export type SharedFeedLight = {
  rev: number;
  presence: unknown;
  nodeStatus: unknown;
  syncedAt: number;
};

const sharedPub = ((globalThis as any).__feedSharedPub ??= { at: 0, rev: -1, syncedAt: -1 }) as {
  at: number;
  rev: number;
  syncedAt: number;
};

/**
 * Owner-only: mirror the prepared snapshot to Redis. Called on every fleet-sync
 * tick (~200 ms); internally rate-limited to ≤1/s and skips when nothing changed
 * except to refresh the key before it expires (keeps replicas warm while idle).
 * Reuses preparedFeedBody() so it is still exactly ONE snapshot build per window,
 * now shared across the whole fleet of web processes instead of rebuilt per one.
 */
export async function publishSharedFeed(): Promise<void> {
  if (!ownsFeed() || !redisReady()) return;
  const now = Date.now();
  if (now - sharedPub.at < SHARED_FEED_MIN_INTERVAL_MS) return; // ≤1 publish/s
  const snap = getFeedSnapshot() as Record<string, any>;
  const changed = snap.rev !== sharedPub.rev || snap.syncedAt !== sharedPub.syncedAt;
  // Even when unchanged, re-publish at half-TTL so the key never lapses under a
  // steady idle fleet (which would drop replicas back to the local fallback).
  if (!changed && now - sharedPub.at < SHARED_FEED_TTL_MS / 2) return;
  sharedPub.at = now;
  sharedPub.rev = snap.rev;
  sharedPub.syncedAt = snap.syncedAt;
  const body = preparedFeedBody(); // same cached bytes the owner serves to its own tabs
  await redisSetString(SHARED_FEED_BODY_KEY, body, SHARED_FEED_TTL_MS);
  await redisSetJson(
    SHARED_FEED_LIGHT_KEY,
    { rev: snap.rev, presence: snap.presence, nodeStatus: snap.nodeStatus, syncedAt: snap.syncedAt },
    SHARED_FEED_TTL_MS,
  );
}

/** Non-owner read of the owner's mirrored body. Null when this process owns the
 *  feed (build locally instead) or the mirror is cold — callers fall back. */
export async function getSharedFeedBody(): Promise<string | null> {
  if (ownsFeed() || !redisReady()) return null;
  return redisGetString(SHARED_FEED_BODY_KEY);
}

/** Non-owner read of the light header for the rev-unchanged fast path. */
export async function getSharedFeedLight(): Promise<SharedFeedLight | null> {
  if (ownsFeed() || !redisReady()) return null;
  return redisGetJson<SharedFeedLight>(SHARED_FEED_LIGHT_KEY);
}

/**
 * Health surface for /api/status. Makes the scale invariant "feed source =
 * shared" observable: a ROLE=web replica that reports source:"local" (or
 * mirrorWarm:false) is misconfigured — Redis is down, or the owner isn't
 * publishing — and would be serving its own empty Maps. On the owner it reports
 * how recently the mirror was refreshed, so a stalled publisher is visible too.
 */
export async function feedHealth() {
  const owner = ownsFeed();
  const out = {
    owner,
    source: feedSource(),
    redis: redisReady(),
    ttlMs: payloadTtlMs(),
    nodes: beats.size,
    mirrorWarm: null as boolean | null,
    lastPublishAgeMs: owner && sharedPub.at ? Date.now() - sharedPub.at : null,
  };
  if (!owner && redisReady()) {
    out.mirrorWarm = !!(await getSharedFeedLight());
  }
  return out;
}

/**
 * Pure projection of a full snapshot down to one node. Output size is
 * independent of fleet size, so a page showing ONE node never pays for the
 * whole fleet. Shared by the owner (projecting getFeedSnapshot()) and by
 * replicas (projecting the parsed shared body), so both paths agree exactly.
 */
export function projectNodeSlice(full: Record<string, any>, nodeKey: string) {
  const key = String(nodeKey ?? "").trim();
  const pickByNode = (map: Record<string, unknown> | undefined) =>
    map && key in map ? { [key]: map[key] } : {};
  return {
    rev: full.rev,
    node: key,
    beats: pickByNode(full.beats),
    userTotals: pickByNode(full.userTotals),
    userTotalsByProto: pickByNode(full.userTotalsByProto),
    fleetIps: pickByNode(full.fleetIps),
    archivedByNode: pickByNode(full.archivedByNode),
    nodeHourly: pickByNode(full.nodeHourly),
    presence: pickByNode(full.presence),
    nodeStatus: pickByNode(full.nodeStatus),
    events: Array.isArray(full.events)
      ? full.events.filter((e: any) => String(e?.nodeId ?? e?.node ?? "") === key).slice(-50)
      : [],
    syncedAt: full.syncedAt,
    at: full.at,
  };
}

/**
 * Per-node slice of the LOCAL fleet snapshot (owner path). Reuses
 * getFeedSnapshot(), so there is still exactly one place that builds the heavy
 * snapshot — this only projects it down to one node. Non-owner replicas project
 * the shared body via projectNodeSlice() directly in the GET handler.
 */
export function getNodeFeedSlice(nodeKey: string) {
  return projectNodeSlice(getFeedSnapshot() as Record<string, any>, nodeKey);
}
