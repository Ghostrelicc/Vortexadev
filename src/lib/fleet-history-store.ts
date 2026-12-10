// Rolling fleet traffic history built from live node heartbeats.
//
// The panel's `/api/system/traffic` returns synthetic buckets when running
// against the preview, and empty data when there's no historical store on
// the server. To show real "usage across all nodes" on the dashboard we
// poll the heartbeat endpoint (which returns each node's cumulative NIC
// rx/tx counters) and compute per-node deltas locally, bucketed by hour
// and persisted in localStorage.

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { withMasterBeat } from "./master-beat";
import { getBeats, getNodeHourly, getRetiredNodeHourly, type NodeHourlyBucket } from "@/lib/node-feed";
import { listNodes } from "@/lib/nodes-store";

/** Node ids that still exist in the panel. Empty set = unknown (don't filter). */
function knownNodeIds(): Set<string> {
  try { return new Set(listNodes().map((n) => String(n.id))); } catch { return new Set(); }
}

const KEY = "gr.fleet.history.v2";
const LAST_KEY = "gr.fleet.history.last.v2";
const NODE_KEY = "gr.node.history.v2";
const BUCKET_MS = 3600_000; // 1 hour
const MAX_BUCKETS = 24 * 400; // ~400 days
const POLL_MS = 30_000;

/** Stable empty results, so a pending query never hands components a new
 *  array/object identity on every render. */
const EMPTY_BUCKETS: FleetBucket[] = [];
const EMPTY_LIVE = { rxBytes: 0, txBytes: 0 };

/** Shared query keys — one request per key, no matter how many cards mount. */
export const fleetHistoryQueryKey = ["panel", "fleet-history"] as const;
export function nodeHistoryQueryKey(nodeId: string | null | undefined) {
  return ["panel", "fleet-node-history", nodeId ?? "__none__"] as const;
}

/** De-phase pollers that mount in the same tick (see panel-queries.ts). */
function pollJitter(ms: number, spread = 0.25): number {
  return Math.round(ms * (1 + Math.random() * spread));
}

/** Hourly usage bucket. Per-protocol fields are optional: legacy client buckets
 *  computed before the server split lacked them, and older nodes may still not
 *  report per-protocol counters. Missing => "unknown split", not "zero". */
export interface FleetBucket {
  t: string;
  rxBytes: number; txBytes: number;
  xrayRxBytes?: number; xrayTxBytes?: number;
  sshRxBytes?: number;  sshTxBytes?: number;
  zivpnRxBytes?: number; zivpnTxBytes?: number;
  /** Physical NIC bytes moved in this bucket — what the host meters for
   *  billing. VPN fields above are payload-only; NIC includes everything
   *  else the box moved on its uplink. Optional for backwards compat with
   *  older persisted buckets. */
  nicRxBytes?: number; nicTxBytes?: number;
}

/**
 * Physical wire bytes for one bucket, or null when this bucket never carried
 * NIC counters.
 *
 * Do NOT fall back to `rxBytes`/`txBytes` here or in any NIC view: those are
 * the VPN payload ledger. Substituting them made "NIC usage" render the exact
 * same figure as "VPN traffic" (with the directions mirrored) for any node
 * whose NIC deltas had not accrued yet — a freshly added node showed e.g.
 * 32.4 KiB of "wire traffic" that was really just its VPN payload. A bucket
 * with no NIC counters is unknown wire traffic and must be skipped, not
 * invented.
 */
export function nicBucketBytes(r: FleetBucket): { rx: number; tx: number } | null {
  const nrx = Number(r.nicRxBytes);
  const ntx = Number(r.nicTxBytes);
  const hasRx = r.nicRxBytes !== undefined && Number.isFinite(nrx);
  const hasTx = r.nicTxBytes !== undefined && Number.isFinite(ntx);
  if (!hasRx && !hasTx) return null;
  return { rx: hasRx ? Math.max(0, nrx) : 0, tx: hasTx ? Math.max(0, ntx) : 0 };
}

interface LastSnap { rxBytes: number; txBytes: number; at: number; vpsRx?: number; vpsTx?: number }



function loadLast(): Record<string, LastSnap> {
  if (typeof window === "undefined") return {};
  try { return JSON.parse(localStorage.getItem(LAST_KEY) || "{}"); } catch { return {}; }
}
function saveLast(v: Record<string, LastSnap>) {
  try { localStorage.setItem(LAST_KEY, JSON.stringify(v)); } catch { /* quota */ }
}
function loadHistory(): FleetBucket[] {
  if (typeof window === "undefined") return [];
  try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; }
}
function saveHistory(v: FleetBucket[]) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* quota */ }
}
function loadNodeHistoryMap(): Record<string, FleetBucket[]> {
  if (typeof window === "undefined") return {};
  try { return JSON.parse(localStorage.getItem(NODE_KEY) || "{}"); } catch { return {}; }
}
function saveNodeHistoryMap(v: Record<string, FleetBucket[]>) {
  try { localStorage.setItem(NODE_KEY, JSON.stringify(v)); } catch { /* quota */ }
}

/* ── Retired-node archive ─────────────────────────────────────────────────
 * Deleting a node erases the node itself everywhere, but the wire traffic it
 * already moved really happened. Before its rows are dropped we fold them in
 * here, so fleet-wide NIC totals, the hourly graph and the monthly ledger
 * never fall when a node is removed. Nothing in here identifies the node. */
const RETIRED_KEY = "gr.fleet.retired.v2";
export interface RetiredArchive { buckets: FleetBucket[]; rxBytes: number; txBytes: number }

export function readRetired(): RetiredArchive {
  if (typeof window === "undefined") return { buckets: [], rxBytes: 0, txBytes: 0 };
  try {
    const v = JSON.parse(localStorage.getItem(RETIRED_KEY) || "null") as RetiredArchive | null;
    if (!v) return { buckets: [], rxBytes: 0, txBytes: 0 };
    return {
      buckets: Array.isArray(v.buckets) ? v.buckets : [],
      rxBytes: Number(v.rxBytes) || 0,
      txBytes: Number(v.txBytes) || 0,
    };
  } catch { return { buckets: [], rxBytes: 0, txBytes: 0 }; }
}
function saveRetired(v: RetiredArchive) {
  try { localStorage.setItem(RETIRED_KEY, JSON.stringify(v)); } catch { /* quota */ }
}

/** Move one node's history + cumulative counters into the retired archive and
 *  delete its own records. Returns the bytes that were archived.
 *
 *  The panel database is the authoritative ledger (it also recorded hours when
 *  this browser was closed), so its rows are merged with the local buckets —
 *  keeping the larger value per hour — before the node's own records go away. */
export async function retireNodeHistory(nodeId: string): Promise<{ rxBytes: number; txBytes: number }> {
  if (typeof window === "undefined" || !nodeId) return { rxBytes: 0, txBytes: 0 };
  const nodeHist = loadNodeHistoryMap();
  const last = loadLast();
  const archive = readRetired();

  // Server ledger only. The local map is a mirror of it, so max-merging the
  // two could only ever archive a stale browser copy on top of the truth.
  const rows = (await fetchServerNodeHistory(nodeId))[nodeId] ?? [];
  const byHour = new Map(archive.buckets.map((b) => [b.t, { ...b }]));
  let rx = 0; let tx = 0;
  for (const r of rows) {
    const drx = Number(r.rxBytes) || 0;
    const dtx = Number(r.txBytes) || 0;
    rx += drx; tx += dtx;
    const cur = byHour.get(r.t) ?? { t: r.t, rxBytes: 0, txBytes: 0 };
    cur.rxBytes += drx; cur.txBytes += dtx;
    byHour.set(r.t, cur);
  }
  archive.buckets = Array.from(byHour.values()).sort((a, b) => a.t.localeCompare(b.t));
  if (archive.buckets.length > MAX_BUCKETS) archive.buckets.splice(0, archive.buckets.length - MAX_BUCKETS);

  // The live "all-time cumulative" card reads the last counters, not buckets.
  const snap = last[nodeId];
  archive.rxBytes += Number(snap?.rxBytes ?? 0);
  archive.txBytes += Number(snap?.txBytes ?? 0);

  delete nodeHist[nodeId];
  delete last[nodeId];
  saveNodeHistoryMap(nodeHist);
  saveLast(last);
  saveRetired(archive);
  return { rxBytes: Number(snap?.rxBytes ?? 0) || rx, txBytes: Number(snap?.txBytes ?? 0) || tx };
}


function bucketKey(t: number) { return new Date(Math.floor(t / BUCKET_MS) * BUCKET_MS).toISOString(); }

type Beat = { rxBytes?: number; txBytes?: number; vpsRxBytes?: number; vpsTxBytes?: number; lastSeenAt?: number };

/** Ingest current heartbeat snapshot, credit deltas to the current hour. */
/** Deltas pushed to the panel database so history is not browser-only.
 *
 *  Writes are batched: hourly buckets are merged in memory and flushed at most
 *  once every FLUSH_MS (plus once on page hide). The live UI reads the in-memory
 *  push snapshot, so the database only ever sees one small periodic upsert per
 *  node/hour instead of a row write on every heartbeat tick. */
type Delta = { nodeId: string; hour: string; rxBytes: number; txBytes: number };
// (flush timer / pending queue removed with the relay below)

// DEPRECATED — do not resurrect.
//
// This used to be the ONLY writer of the legacy `node_traffic` table for
// remote nodes: a browser relay that batched hourly deltas and POSTed them to
// /system/node-traffic every 5 minutes, while an admin tab was open. Every
// "Usage by period" card read that table, so with no tab open (or one silent
// failure) they showed 0 B indefinitely while real traffic flowed.
//
// The panel now serves those cards from the server-side heartbeat ledger
// (`/api/traffic` -> readNodeHourly()), which is written on every beat with no
// browser involved. The relay is intentionally a no-op: keeping it would let a
// second, always-stale copy of the truth drift back into the UI.
function persistDeltas(_deltas: Delta[]) {
  /* no-op: the server owns traffic history (see src/routes/api/traffic.ts) */
}

/** Server-side hourly buckets per node — the panel heartbeat ledger.
 *
 *  This used to call the legacy Python `/system/node-traffic` table, which was
 *  only ever written by the browser relay that is now a no-op: a frozen second
 *  ledger that could only make numbers wrong. It reads the authoritative
 *  server ledger instead. */
export async function fetchServerNodeHistory(nodeId?: string) {
  try {
    const all = (await getNodeHourly()) as unknown as Record<string, FleetBucket[]>;
    if (!nodeId) return all;
    return all[nodeId] ? { [nodeId]: all[nodeId] } : {};
  } catch { return {}; }
}

/** Refresh the live cumulative counters only.
 *
 *  ACCOUNTING IS NOT DONE HERE — do not resurrect it.
 *
 *  This function used to be a second, browser-local ledger: it diffed each
 *  node's cumulative heartbeat counters and accumulated the result into
 *  localStorage hourly buckets, which were then max-merged with the panel's own
 *  server-side buckets. That produced three separate bugs:
 *
 *    • the same VPN bytes were measured twice (server per-user accrual +
 *      browser transport-counter accrual), so a node could read ~2x the sum of
 *      its users' real usage;
 *    • transport/NIC counters keep moving when nobody is connected, so period
 *      cards kept climbing after a user went offline;
 *    • the buckets were persisted per browser, so an old inflated value could
 *      never be corrected by the server and survived forever (the 520 MB /
 *      985 MB "Last hour" readings).
 *
 *  The panel now accrues every hourly bucket itself, from cumulative counters,
 *  idempotently. This only tracks the latest counters for the live all-time
 *  card, and erases any corrupted history a previous build left behind. */
export function ingestBeats(beats: Record<string, Beat>) {
  const now = Date.now();
  const last = loadLast();

  // One-time repair: drop browser-accrued buckets from earlier builds. They are
  // unverifiable duplicates of the server ledger, so they are deleted rather
  // than scaled or hidden.
  purgeLegacyLocalHistory();

  for (const [id, b] of Object.entries(beats)) {
    const rx = Number(b.rxBytes ?? 0);
    const tx = Number(b.txBytes ?? 0);
    const vrx = Number(b.vpsRxBytes ?? 0);
    const vtx = Number(b.vpsTxBytes ?? 0);
    if (!rx && !tx && !vrx && !vtx) continue;
    last[id] = { rxBytes: rx, txBytes: tx, at: now, vpsRx: vrx, vpsTx: vtx };
  }

  // Drop counters for nodes that no longer exist (deleted / reinstalled under a
  // new id). Keeping them made their cumulative bytes stack on top of the live
  // node forever, which showed ~2× the real Xray usage on the all-time card.
  const known = knownNodeIds();
  if (known.size) {
    for (const id of Object.keys(last)) {
      if (!known.has(id) && !(id in beats)) delete last[id];
    }
  }

  saveLast(last);
  return [] as FleetBucket[];
}

const PURGED_KEY = "gr.fleet.history.purged.v3";

/** Delete the legacy browser-accrued bucket caches exactly once per browser.
 *  Server-accrued rows are re-absorbed on the next poll, so nothing real is
 *  lost — only the duplicated local copy of it. */
function purgeLegacyLocalHistory() {
  if (typeof window === "undefined") return;
  try {
    if (localStorage.getItem(PURGED_KEY)) return;
    localStorage.removeItem(KEY);
    localStorage.removeItem(NODE_KEY);
    localStorage.setItem(PURGED_KEY, String(Date.now()));
  } catch { /* quota / privacy mode */ }
}

export function readNodeHistory(nodeId: string | null | undefined): FleetBucket[] {
  if (!nodeId) return [];
  const all = loadNodeHistoryMap();
  return all[nodeId] ?? [];
}

/** MIRROR the server-accrued per-node buckets into the local cache.
 *
 *  This is a cache, not a ledger: the server rows REPLACE whatever this browser
 *  holds. It used to max-merge the two (`mergeBuckets`), which made the cache a
 *  competing source — a stale or inflated local bucket outranked the server
 *  forever, so a server-side correction (counter re-baseline, alias dedupe)
 *  could never lower a number, and two browsers could show different traffic
 *  for the same hour. A cache miss renders nothing rather than reconstructing
 *  traffic from another source. */
export function absorbServerNodeHistory(serverByNode: Record<string, FleetBucket[]>) {
  const map = loadNodeHistoryMap();
  let touched = false;
  for (const [id, rows] of Object.entries(serverByNode)) {
    if (!Array.isArray(rows) || rows.length === 0) continue;
    const mirrored = rows.slice(-MAX_BUCKETS).map((r) => ({ ...r }));
    map[id] = mirrored;
    touched = true;
  }
  if (touched) saveNodeHistoryMap(map);
}

/** Live snapshot of cumulative bytes across every reporting node right now.
 *  Falls back to the last persisted per-node counters when a beat is an idle
 *  beacon (no byte fields) so the dashboard never flips back to 0 B. */
export function currentFleetTotals(beats: Record<string, Beat>) {
  const last = loadLast();
  const known = knownNodeIds();
  let rx = 0, tx = 0;
  const ids = new Set([...Object.keys(beats), ...Object.keys(last)]);
  for (const id of ids) {
    // Only nodes that still exist may contribute. A stale id left behind by a
    // deleted or reinstalled node used to add its whole cumulative total on top
    // of the live one, doubling the reported traffic.
    if (known.size && !known.has(id)) continue;
    const b = beats[id];
    const l = last[id];
    // If the current beat includes explicit counters, trust it even when it is
    // lower than an old stored value. Older builds stored physical-NIC totals;
    // new agents store VPN-only totals, so max(old,current) resurrected fake
    // usage forever. Fall back to last only for idle beacons with no counters.
    rx += b?.rxBytes === undefined ? Number(l?.rxBytes ?? 0) : Number(b.rxBytes ?? 0);
    tx += b?.txBytes === undefined ? Number(l?.txBytes ?? 0) : Number(b.txBytes ?? 0);
  }
  // Traffic from deleted nodes stays in the fleet figure on purpose.
  const retired = readRetired();
  return { rxBytes: rx + retired.rxBytes, txBytes: tx + retired.txBytes };

}

/** Convert the server-side per-node hourly map into fleet rows summed across
 *  nodes that still exist. Server buckets carry per-protocol counters — we
 *  preserve them here so dashboards can render Xray/SSH/ZIVPN slices without
 *  falling back to "everything is Xray".
 */
function foldServerHourly(
  serverByNode: Record<string, NodeHourlyBucket[]>,
): FleetBucket[] {
  const known = knownNodeIds();
  const merged = new Map<string, FleetBucket>();
  for (const [nodeId, rows] of Object.entries(serverByNode)) {
    if (known.size && !known.has(nodeId)) continue; // deleted / reinstalled
    for (const r of rows) {
      const cur = merged.get(r.t) ?? {
        t: r.t, rxBytes: 0, txBytes: 0,
        xrayRxBytes: 0, xrayTxBytes: 0,
        sshRxBytes: 0,  sshTxBytes: 0,
        zivpnRxBytes: 0, zivpnTxBytes: 0,
      };
      cur.rxBytes += r.rxBytes; cur.txBytes += r.txBytes;
      cur.xrayRxBytes = (cur.xrayRxBytes ?? 0) + r.xrayRxBytes;
      cur.xrayTxBytes = (cur.xrayTxBytes ?? 0) + r.xrayTxBytes;
      cur.sshRxBytes  = (cur.sshRxBytes  ?? 0) + r.sshRxBytes;
      cur.sshTxBytes  = (cur.sshTxBytes  ?? 0) + r.sshTxBytes;
      cur.zivpnRxBytes = (cur.zivpnRxBytes ?? 0) + r.zivpnRxBytes;
      cur.zivpnTxBytes = (cur.zivpnTxBytes ?? 0) + r.zivpnTxBytes;
      // Wire counters accrued server-side, so every node (not just the master)
      // reports real NIC usage even when no browser tab was open.
      cur.nicRxBytes = (cur.nicRxBytes ?? 0) + (Number(r.nicRxBytes) || 0);
      cur.nicTxBytes = (cur.nicTxBytes ?? 0) + (Number(r.nicTxBytes) || 0);
      merged.set(r.t, cur);
    }
  }
  return Array.from(merged.values()).sort((a, b) => a.t.localeCompare(b.t));
}

/**
 * React hook: fleet-wide hourly history + live totals.
 *
 * Routed through TanStack Query (was: bespoke `fetch` + `setInterval` in every
 * consumer). Multiple cards mounting together now share ONE in-flight request
 * per query key, and the request is cancelled when the last one unmounts.
 */
export function useFleetHistory() {
  const { data } = useQuery({
    queryKey: fleetHistoryQueryKey,
    queryFn: async () => {
      const raw = await getBeats<Beat>();
      const beats = await withMasterBeat(raw);
      ingestBeats(beats); // live counters only — no local accounting
      // Single authoritative history: the server-side hourly ledger. It is
      // accrued on every accepted heartbeat with no browser involved, so it
      // is complete, and it is the ONLY source folded in here.
      const serverByNode = await getNodeHourly();
      absorbServerNodeHistory(serverByNode as unknown as Record<string, FleetBucket[]>);
      const serverRows = foldServerHourly(serverByNode);
      // Retired-node buckets from the server, shared across every admin.
      let sharedRetiredRows: FleetBucket[] = [];
      try {
        const sharedRetired = await getRetiredNodeHourly();
        sharedRetiredRows = foldServerHourly({ __retired: sharedRetired });
      } catch { /* older server without retiredNodeHourly */ }
      // Live and retired node sets are disjoint, so they are SUMMED.
      const combined = addBuckets(serverRows, sharedRetiredRows);
      return {
        history: addBuckets(combined, readRetired().buckets),
        live: currentFleetTotals(beats),
      };
    },
    refetchInterval: pollJitter(POLL_MS),
    staleTime: POLL_MS / 2,
    placeholderData: (prev) => prev,
  });

  return {
    history: data?.history ?? EMPTY_BUCKETS,
    live: data?.live ?? EMPTY_LIVE,
  };
}

/** Sum two series bucket-by-bucket (used to fold retired-node traffic back in). */
function addBuckets(a: FleetBucket[], b: FleetBucket[]): FleetBucket[] {
  if (!b.length) return a;
  const out = new Map<string, FleetBucket>();
  for (const r of [...a, ...b]) {
    const cur = out.get(r.t);
    if (!cur) out.set(r.t, { ...r });
    else { cur.rxBytes += Number(r.rxBytes) || 0; cur.txBytes += Number(r.txBytes) || 0; }
  }
  return Array.from(out.values()).sort((x, y) => x.t.localeCompare(y.t));
}

/* mergeBuckets() lived here. It reconciled the browser cache against the
 * server ledger with Math.max per field, which let a stale local bucket beat a
 * corrected server value permanently. The server ledger is now the only
 * source; the local map only mirrors it. */

/** React hook: hourly traffic for one node, read from the panel's ledger.
 *  Shares one request per node id across every card that asks for it. */
export function useNodeHistory(nodeId: string | null | undefined) {
  const { data } = useQuery({
    queryKey: nodeHistoryQueryKey(nodeId),
    enabled: Boolean(nodeId),
    queryFn: async () => {
      const raw = await getBeats<Beat>();
      ingestBeats(await withMasterBeat(raw)); // live counters only
      // Server-authoritative buckets for this node. Browser-local buckets are
      // deliberately NOT merged: they were a second measurement of the same
      // bytes. An empty ledger means no measured traffic.
      const serverByNode = nodeId ? await getNodeHourly() : {};
      const server = (nodeId && serverByNode[nodeId]) ? (serverByNode[nodeId] as FleetBucket[]) : [];
      if (nodeId && server.length) absorbServerNodeHistory({ [nodeId]: server });
      return server;
    },
    refetchInterval: pollJitter(POLL_MS),
    staleTime: POLL_MS / 2,
    placeholderData: (prev) => prev,
  });

  return { history: data ?? EMPTY_BUCKETS };
}

