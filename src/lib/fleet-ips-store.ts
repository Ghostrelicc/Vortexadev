// Combined per-account device registry.
//
// The IP limit belongs to the ACCOUNT, not to a single node: 50 devices on the
// SG node plus 10 on the DE node against a cap of 60 is exactly at the limit,
// 61 is over it. Every node reports the client IPs it currently serves per
// user in its heartbeat; the panel merges them and decides which IPs are
// surplus. This store exposes that merged view to the UI so the admin sees the
// same number the enforcement uses.

import { useEffect, useState } from "react";
import { getFeed, type FleetIps } from "./node-feed";
import { startPoll } from "./poll";

let cache: Record<string, FleetIps> = {};
let started = false;
const subs = new Set<(v: Record<string, FleetIps>) => void>();

async function pull() {
  const feed = await getFeed();
  // New object identity every tick so React actually re-renders consumers.
  cache = { ...(feed.fleetIps ?? {}) };

  // Always notify, even when the snapshot is byte-identical: device rows carry
  // timestamps and consumers drop stale ones at render time, so the "x / limit"
  // count on a card only decays back to 0 if we re-render on every tick.
  for (const fn of subs) fn(cache);
}


function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  startPoll(pull, 10_000, { pushKinds: ["node.status", "fleet.alert"] });
}

export function useFleetIps(): Record<string, FleetIps> {
  const [value, setValue] = useState(cache);
  useEffect(() => {
    start();
    subs.add(setValue);
    setValue(cache);
    return () => { subs.delete(setValue); };
  }, []);
  return value;
}

/** Keep only the devices a given service plane reported. An SSH account and an
 *  Xray account can share a username; without this filter each showed the
 *  other's live IPs. Rows from older agents carry no plane tag and are kept. */
export function fleetIpsForPlane(
  all: Record<string, FleetIps>,
  plane?: "xray" | "ssh" | "zivpn",
): Record<string, FleetIps> {
  if (!plane) return all;
  const out: Record<string, FleetIps> = {};
  for (const [user, row] of Object.entries(all)) {
    const devices = (row.devices ?? []).filter((d) => !d.svc?.length || d.svc.includes(plane));
    if (!devices.length) {
      if (row.devices?.length) continue;
      out[user] = row;
      continue;
    }
    const keep = new Set(devices.map((d) => d.ip));
    out[user] = { ips: row.ips.filter((ip) => keep.has(ip)), byNode: row.byNode, devices };
  }
  return out;
}

/** Devices this account has online across the whole fleet (deduped by IP). */
export function fleetDevices(
  all: Record<string, FleetIps>,
  ...names: Array<string | undefined>
): {
  /** Live tunnels, NOT unique IPs: a household behind one NAT is many devices. */
  count: number;
  ips: string[];
  byNode: Record<string, number>;
  devices: { ip: string; nodes: string[]; at: number; conns: number; up?: number; down?: number; measurementsByNode?: Record<string, { conns: number; up?: number; down?: number }> }[];
} {
  const ips = new Set<string>();
  const byNode: Record<string, number> = {};
  const byIp = new Map<string, { ip: string; nodes: string[]; at: number; conns: number; up?: number; down?: number; measurementsByNode?: Record<string, { conns: number; up?: number; down?: number }> }>();
  // UUID is passed first by current callers and is authoritative when present.
  // Do not merge legacy aliases that may belong to another protocol account.
  const primary = names.find((name) => name && all[name]);
  const selected = primary ? [primary] : names;
  for (const name of selected) {
    const row = name ? all[name] : undefined;
    if (!row) continue;
    for (const ip of row.ips) ips.add(ip);
    // Alias rows can describe the same account/session. Keep the largest
    // per-node count instead of adding duplicates across panel/Linux names.
    for (const [node, n] of Object.entries(row.byNode)) byNode[node] = Math.max(byNode[node] ?? 0, n);
    for (const d of row.devices ?? []) {
      const conns = Math.max(1, Math.round(Number(d.conns ?? 1)) || 1);
      const up = typeof d.up === "number" && d.up >= 0 ? d.up : undefined;
      const down = typeof d.down === "number" && d.down >= 0 ? d.down : undefined;
      const prev = byIp.get(d.ip);
      if (!prev) byIp.set(d.ip, { ip: d.ip, nodes: [...d.nodes], at: d.at, conns, up, down, measurementsByNode: d.measurementsByNode });
      else {
        prev.at = Math.max(prev.at, d.at);
        // Alias rows describe the same sockets — keep the largest, don't add.
        prev.conns = Math.max(prev.conns, conns);
        // Per-IP session bytes come from one node's counters; keep the largest
        // seen so a stale alias row can't shrink the displayed usage.
        if (up !== undefined) prev.up = Math.max(prev.up ?? 0, up);
        if (down !== undefined) prev.down = Math.max(prev.down ?? 0, down);
        for (const n of d.nodes) if (!prev.nodes.includes(n)) prev.nodes.push(n);
      }
    }
  }
  // A snapshot that arrived before the last poll can still carry devices whose
  // node stopped reporting them. Anything older than one poll window plus the
  // node's own beat interval is not online any more, so it must not be counted.
  const STALE_MS = 45_000;
  const now = Date.now();
  const devices = [...byIp.values()]
    .filter((d) => !d.at || now - d.at <= STALE_MS)
    .sort((a, b) => b.at - a.at);
  const live = new Set(devices.map((d) => d.ip));
  for (const ip of [...ips]) if (byIp.has(ip) && !live.has(ip)) ips.delete(ip);
  for (const node of Object.keys(byNode)) {
    if (!devices.some((d) => d.nodes.includes(node))) delete byNode[node];
  }
  // Devices = live tunnels across the fleet, so several phones on one home IP
  // are no longer reported (or limited) as a single device.
  const count = devices.length ? devices.reduce((n, d) => n + d.conns, 0) : ips.size;
  return { count, ips: [...ips], byNode, devices };

}
