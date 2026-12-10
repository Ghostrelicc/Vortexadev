// Heartbeat mirror from the FastAPI agent.
//
// On the installed VPS, nginx/FastAPI own `/api/public/node-heartbeat`, so node
// reports land in the Python agent and never reach this process's beat Maps.
// Every TS server job that reads beats (node registry facts, speed history,
// node data caps, fleet presence) therefore saw an empty fleet in production.
// This module polls the agent's snapshot with the internal token and exposes a
// merged, read-only view. It never books usage: the agent's ledger stays the
// single source of account traffic.

import { readBeats, ONLINE_STALE_MS } from "@/lib/heartbeat/feed-snapshot.server";
import type { Entry } from "@/lib/heartbeat/types";

const POLL_MS = 10_000;
let mirrored: Record<string, Entry> = {};
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;

function lastSeen(b: Partial<Entry> | undefined): number {
  if (!b) return 0;
  const v = b as { onlineAt?: number; lastSeenAt?: number };
  return Math.max(Number(v.onlineAt) || 0, Number(v.lastSeenAt) || 0);
}

/** Pure merge: the newer report per node wins; stale reports keep identity
 *  facts but drop live figures, matching readBeats(). */
export function mergeBeatViews(
  local: Record<string, Entry>,
  agent: Record<string, Entry>,
  now = Date.now(),
): Record<string, Entry> {
  const out: Record<string, Entry> = { ...local };
  for (const [id, beat] of Object.entries(agent)) {
    if (!beat || typeof beat !== "object") continue;
    if (lastSeen(out[id]) >= lastSeen(beat)) continue;
    const fresh = now - lastSeen(beat) <= ONLINE_STALE_MS;
    out[id] = fresh
      ? beat
      : ({ ...beat, onlineUsers: [], sessions: [], vpnSessions: 0, userDelta: {}, nicIn: 0, nicOut: 0 } as Entry);
  }
  return out;
}

/** Beats this panel knows about, from either receiver. Synchronous: reads the
 *  last mirrored agent snapshot, never waits on the network. */
export function readFleetBeats(): Record<string, Entry> {
  return mergeBeatViews(readBeats(), mirrored);
}

export function setMirroredBeatsForTest(next: Record<string, Entry>): void {
  mirrored = next;
}

async function pollOnce(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const { agentFetch, internalAgentCall } = await import("@/lib/fleet.server");
    const call = internalAgentCall();
    if (!call.internalToken) return;
    const snap = await agentFetch<{ beats?: Record<string, Entry> }>(call, "/public/node-heartbeat");
    if (snap && snap.beats && typeof snap.beats === "object") mirrored = snap.beats;
  } catch {
    // Agent restarting: keep the previous view; staleness rules zero it out.
  } finally {
    inFlight = false;
  }
}

/** Starts only when the installer configured a separate FastAPI agent. */
export function startAgentBeatMirror(): void {
  if (timer || !(process.env["AGENT_URL"] || "").trim()) return;
  void pollOnce();
  timer = setInterval(() => void pollOnce(), POLL_MS);
  (timer as { unref?: () => void }).unref?.();
}
