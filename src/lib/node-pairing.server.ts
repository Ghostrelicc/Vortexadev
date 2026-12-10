// One answer to "is this node paired, and with which certificate?"
//
// The pin table in node-handshake.ts is process-local. The panel runs at least
// two processes (web + worker) and both restart independently, so a node that
// handshakes / beats into one process was invisible to the other: RPC answered
// "node not paired — waiting for handshake" and every account push came back as
// "queued for first heartbeat (node not paired yet)" forever, even while
// signed heartbeats were arriving.
//
// Resolution order — each step is itself proof of possession of the node
// secret, so nothing here weakens pinning:
//   1. in-memory pin (handshake / beat in THIS process)
//   2. fingerprint carried by a recent HMAC-verified heartbeat
//   3. the mirrored registry row's mTlsFingerprint (written by the installer)
//   4. a re-read of the durable store (pins another process saved)
//
// Whatever we resolve is written back into the local pin table, so the slow
// paths run once per process, not once per call.

import { getNodePin, getNodePinByUuid, setNodePin } from "@/routes/api/public/node-handshake";
import { readBeats } from "@/lib/heartbeat/feed-snapshot.server";
import { nodeAliases } from "@/lib/heartbeat/node-alias.server";
import { persist } from "@/lib/panel-store.server";


const HEX64 = /^[0-9a-f]{64}$/;

const norm = (v: unknown): string => String(v ?? "").trim().toLowerCase();
const valid = (v: unknown): string => (HEX64.test(norm(v)) ? norm(v) : "");

/** Beats older than this are not accepted as pairing proof. */
const BEAT_FRESH_MS = 15 * 60 * 1000;

const rehydrateG = globalThis as unknown as { __pinRehydratedAt?: Map<string, number> };
const REHYDRATE_EVERY_MS = 5_000;

/**
 * Pull the pin another process wrote for THIS node back into this process.
 *
 * This used to call the boot-time persist.hydrate(), i.e. ~13 full-table
 * SELECTs — synchronous on better-sqlite3, so every pairing check against an
 * unpaired node blocked the whole event loop (which is why node-rpc looked
 * unresponsive and its reply-deadline timer never fired on time). Now it is a
 * single indexed row lookup, rate-limited per node.
 */
function rehydratePins(nodeId: string, nodeUuid?: string): void {
  const now = Date.now();
  const seen = (rehydrateG.__pinRehydratedAt ??= new Map<string, number>());
  if (now - (seen.get(nodeId) ?? 0) < REHYDRATE_EVERY_MS) return;
  seen.set(nodeId, now);
  // The durable row may live under the label OR under the stable uuid,
  // depending on which name the agent used when it handshaked. Read both and
  // re-key whatever we find under the label this process is asking about.
  const keys = [nodeId, String(nodeUuid ?? "").trim()].filter(
    (k, i, a) => k && a.indexOf(k) === i,
  );
  for (const key of keys) {
    try {
      const row = persist.readPin(key);
      if (row?.fingerprint) {
        setNodePin(nodeId, row.fingerprint, row.agentPort, row.version, nodeUuid);
        return;
      }
    } catch {
      /* no durable driver configured — steps 1-3 still apply */
    }
  }
}

export interface ResolveOpts {
  /** Node id (label) used as the pin key. */
  nodeId: string;
  /** Stable node uuid, when the caller knows it. */
  nodeUuid?: string;
  /** mTlsFingerprint from the mirrored registry row, when the caller has it. */
  registryFingerprint?: string;
  /** Agent port to record if we have to create the pin. */
  agentPort?: number;
}

/**
 * Resolve the pinned SHA-256 fingerprint for a node, or "" when the node has
 * genuinely never proven itself.
 */
export function resolveNodeFingerprint(opts: ResolveOpts): string {
  const nodeId = String(opts.nodeId ?? "").trim();
  if (!nodeId) return "";

  const pinned = valid(getNodePin(nodeId)?.fingerprint);
  if (pinned) return pinned;

  // Every other name this same box answers to: its uuid, and — for a registry
  // row an operator created by hand — the label the agent beats under, matched
  // through the node's address. Without this an online node whose panel label
  // differs from its agent label looked unpaired forever and every push parked
  // at "queued for first heartbeat".
  const aliases = [nodeId, String(opts.nodeUuid ?? "").trim(), ...nodeAliases(nodeId)]
    .map((k) => String(k ?? "").trim())
    .filter((k, i, a) => k && a.indexOf(k) === i);

  const adopt = (fp: string, agentPort?: number, version?: string): string => {
    setNodePin(nodeId, fp, opts.agentPort ?? agentPort, version, opts.nodeUuid);
    return fp;
  };

  // A rename changes the map key used by handshake/heartbeat, but not the
  // node's stable UUID. Re-key an existing verified pin under the current
  // label instead of incorrectly reporting "not paired" forever.
  for (const alias of aliases) {
    const aliasPin = getNodePin(alias) ?? getNodePinByUuid(alias);
    const fp = valid(aliasPin?.fingerprint);
    if (fp) return adopt(fp, aliasPin?.agentPort, aliasPin?.version);
  }

  // 2. recent signed heartbeat. Beats are keyed by the label reported by the
  // agent, so also scan values by stable UUID when the panel label changed.
  const beats = readBeats();
  const candidates = [
    ...aliases.map((alias) => beats[alias]),
    ...aliases
      .map((alias) => Object.values(beats).find((entry) => entry?.nodeUuid === alias))
      .filter(Boolean),
  ];
  for (const beat of candidates) {
    const fp = valid(beat?.fingerprint);
    const fresh = Number(beat?.lastSeenAt) > 0 && Date.now() - Number(beat!.lastSeenAt) < BEAT_FRESH_MS;
    if (fp && fresh) return adopt(fp, beat?.agentPort);
  }

  // 3. registry row written by the installer
  const registry = valid(opts.registryFingerprint);
  if (registry) return adopt(registry);

  // 4. a sibling process already paired this node
  for (const alias of aliases) {
    rehydratePins(alias, opts.nodeUuid);
  }
  for (const alias of aliases) {
    const durable = getNodePin(alias) ?? getNodePinByUuid(alias);
    const fp = valid(durable?.fingerprint);
    if (fp) return adopt(fp, durable?.agentPort, durable?.version);
  }

  return "";
}


/** Convenience wrapper for "may I RPC this node at all?" checks. */
export function nodeIsPaired(opts: ResolveOpts): boolean {
  return resolveNodeFingerprint(opts).length === 64;
}

/**
 * Same resolution order as resolveNodeFingerprint(), plus a final
 * authoritative lookup in the shared durable store.
 *
 * The sync path can only see pins this process wrote or loaded at boot. With
 * Postgres (multi-process panel: web + worker) the durable read is async, so a
 * node that handshaked/beat into the OTHER process looked unpaired forever and
 * every push answered "queued for first heartbeat (node not paired yet)".
 */
export async function resolveNodeFingerprintAsync(opts: ResolveOpts): Promise<string> {
  const sync = resolveNodeFingerprint(opts);
  if (sync) return sync;

  const nodeId = String(opts.nodeId ?? "").trim();
  if (!nodeId) return "";
  const keys = [nodeId, String(opts.nodeUuid ?? "").trim(), ...nodeAliases(nodeId)].filter(
    (k, i, a) => k && a.indexOf(k) === i,
  );

  for (const key of keys) {
    const row = await persist.readPinAsync(key);
    const fp = valid(row?.fingerprint);
    if (fp) {
      setNodePin(nodeId, fp, opts.agentPort ?? row?.agentPort, row?.version, opts.nodeUuid);
      return fp;
    }
  }
  return "";
}

/** Async twin of nodeIsPaired(). */
export async function nodeIsPairedAsync(opts: ResolveOpts): Promise<boolean> {
  return (await resolveNodeFingerprintAsync(opts)).length === 64;
}
