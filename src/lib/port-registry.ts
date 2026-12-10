// Global port registry — single owner of every port the panel hands out.
//
// Before this module each node dialog picked a random agent port and the only
// collision check was "does another node ROW already use it". That missed:
//   - ports reserved for an install that hasn't produced a node row yet
//   - non-agent ports (api / internal / explicitly reserved ranges)
//   - ports freed by a failed install, which stayed claimed forever
//
// Reservations are persisted locally (synchronously, so validation stays a
// pure function) and mirrored to the panel server so every admin browser and
// every restart sees the same allocation table.

import { kvGet, kvPut } from "@/lib/panel-kv";

export type PortKind = "agent" | "api" | "internal" | "reserved";
export type PortState = "reserved" | "active" | "released";

export interface PortReservation {
  port: number;
  kind: PortKind;
  nodeId: string;      // owner node id ("" for panel-wide reservations)
  label: string;       // human readable purpose
  state: PortState;
  createdAt: number;
  updatedAt: number;
}

/** Ports nginx / panel / core services bind on every VPS. Never allocatable. */
export const RESERVED_PORTS: ReadonlyArray<number> = [
  22,    // SSH
  53,    // DNS
  80,    // nginx http
  443,   // nginx https (VPN root)
  2053, 2083, 2087, 2096, // Cloudflare origin https
  5667,  // ZiVPN UDP
  8080, 8880, // nginx alt-http
  8443,  // nginx alt-https (panel / node sub-domain)
  10085, // xray stats gRPC (loopback, but never hand it out)
];

/** Allocation band for agent ports: high, ephemeral-safe, non-obvious. */
export const AGENT_PORT_MIN = 20000;
export const AGENT_PORT_MAX = 60000;

const KEY = "grvpn.ports.v1";
const KV_KEY = "ports";

/** A reservation that never reached "active" is abandoned after this long, so
 *  a crashed / cancelled install cannot leak a port forever. */
const STALE_RESERVATION_MS = 30 * 60_000;

function read(): PortReservation[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return (arr as PortReservation[]).filter(
      (r) => r && Number.isFinite(r.port) && r.port > 0 && r.port < 65536,
    );
  } catch {
    return [];
  }
}

function write(rows: PortReservation[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(rows));
  } catch { /* quota / private mode — server mirror still applies */ }
  void kvPut(KV_KEY, rows);
}

function alive(r: PortReservation, now: number): boolean {
  if (r.state === "released") return false;
  if (r.state === "reserved" && now - r.updatedAt > STALE_RESERVATION_MS) return false;
  return true;
}

/** Every reservation currently holding a port. */
export function listPortReservations(): PortReservation[] {
  const now = Date.now();
  return read().filter((r) => alive(r, now));
}

/** Pull the server-side table on boot so a fresh browser sees existing claims. */
export async function hydratePorts(): Promise<void> {
  const remote = await kvGet<PortReservation[]>(KV_KEY);
  if (!Array.isArray(remote) || remote.length === 0) return;
  const local = read();
  const byPort = new Map<number, PortReservation>();
  for (const r of [...remote, ...local]) {
    if (!r || !Number.isFinite(r.port)) continue;
    const prev = byPort.get(r.port);
    if (!prev || (r.updatedAt || 0) > (prev.updatedAt || 0)) byPort.set(r.port, r);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify([...byPort.values()]));
  } catch { /* ignore */ }
}

export function isReservedPort(port: number): boolean {
  return RESERVED_PORTS.includes(port);
}

/** True when `port` is claimable — not reserved, not held by anyone else. */
export function isPortFree(port: number, exceptNodeId?: string): boolean {
  if (!Number.isFinite(port) || port < 1 || port > 65535) return false;
  if (isReservedPort(port)) return false;
  return !listPortReservations().some(
    (r) => r.port === port && (!exceptNodeId || r.nodeId !== exceptNodeId),
  );
}

/** Who holds a port, if anyone. */
export function portOwner(port: number): PortReservation | undefined {
  return listPortReservations().find((r) => r.port === port);
}

/**
 * Claim a port. Pass `port` to claim a specific one (returns null when it is
 * unavailable), or omit it to auto-allocate the lowest free port in the band —
 * deterministic allocation beats random retry once a fleet gets large.
 */
export function reservePort(input: {
  kind: PortKind;
  nodeId: string;
  label?: string;
  port?: number;
  min?: number;
  max?: number;
}): PortReservation | null {
  const { kind, nodeId } = input;
  const min = input.min ?? AGENT_PORT_MIN;
  const max = input.max ?? AGENT_PORT_MAX;
  let port = input.port;

  if (port != null) {
    if (!isPortFree(port, nodeId)) return null;
  } else {
    const taken = new Set(listPortReservations().map((r) => r.port));
    port = 0;
    for (let p = min; p <= max; p++) {
      if (taken.has(p) || isReservedPort(p)) continue;
      port = p;
      break;
    }
    if (!port) return null; // band exhausted — refuse rather than collide
  }

  const now = Date.now();
  const rows = read().filter((r) => r.port !== port);
  const entry: PortReservation = {
    port,
    kind,
    nodeId,
    label: input.label || `${kind} port`,
    state: "reserved",
    createdAt: now,
    updatedAt: now,
  };
  rows.push(entry);
  write(rows);
  return entry;
}

/** Promote a reservation to active — the install completed and the port is live. */
export function activatePort(port: number): void {
  const rows = read();
  const row = rows.find((r) => r.port === port);
  if (!row) return;
  row.state = "active";
  row.updatedAt = Date.now();
  write(rows);
}

/** Roll a claim back (install failed / operator cancelled). */
export function releasePort(port: number): void {
  write(read().filter((r) => r.port !== port));
}

/** Forget every port a node held — call this when a node is deleted. */
export function releaseNodePorts(nodeId: string): void {
  if (!nodeId) return;
  write(read().filter((r) => r.nodeId !== nodeId));
}

/**
 * Reconcile the registry against the live node rows. Existing fleets predate
 * this module, so their agent ports must be imported or the allocator would
 * happily hand the same port to a new node. Also drops claims whose owner node
 * no longer exists.
 */
export function syncPortsFromNodes(
  nodes: Array<{ id: string; agentPort?: number }>,
): void {
  const now = Date.now();
  const rows = read();
  const ids = new Set(nodes.map((n) => n.id));
  let changed = false;

  // Import unknown agent ports as active claims.
  for (const n of nodes) {
    const port = Number(n.agentPort) || 0;
    if (!port) continue;
    const existing = rows.find((r) => r.port === port);
    if (existing) {
      if (existing.nodeId !== n.id || existing.state !== "active") {
        existing.nodeId = n.id;
        existing.kind = "agent";
        existing.state = "active";
        existing.updatedAt = now;
        changed = true;
      }
      continue;
    }
    rows.push({
      port,
      kind: "agent",
      nodeId: n.id,
      label: `agent port · ${n.id}`,
      state: "active",
      createdAt: now,
      updatedAt: now,
    });
    changed = true;
  }

  // Drop claims owned by deleted nodes, and expire stale reservations.
  const kept = rows.filter((r) => {
    if (r.nodeId && !ids.has(r.nodeId) && r.state === "active") return false;
    return alive(r, now);
  });
  if (kept.length !== rows.length) changed = true;
  if (changed) write(kept);
}

/** Convenience: allocate an agent port for a node in one call. */
export function allocateAgentPort(nodeId: string, label?: string): number {
  const entry = reservePort({ kind: "agent", nodeId, label: label || `agent port · ${nodeId}` });
  return entry?.port ?? 0;
}
