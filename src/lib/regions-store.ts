// Region groups let admins bundle nodes (e.g. nl-* + de-* under "EU-West")
// so plans and ACLs can target a region instead of individual node IDs.
// Storage is localStorage-only until the master control plane exposes /regions.

import { listNodes, type NodeRow } from "./nodes-store";

export interface Region {
  id: string;          // slug, e.g. "eu-west"
  name: string;        // display, e.g. "EU-West"
  nodeIds: string[];   // members
  priceMultiplier: number; // default checkout multiplier for this region (1 = same price)
  createdAt: number;
}

const KEY = "grvpn.regions.v1";

function read(): Region[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? (arr as Region[]) : [];
  } catch { return []; }
}
function write(rows: Region[]) {
  try { localStorage.setItem(KEY, JSON.stringify(rows)); } catch {}
}

export function listRegions(): Region[] { return read(); }

export function saveRegion(r: Region) {
  const rows = read();
  const idx = rows.findIndex((x) => x.id === r.id);
  if (idx >= 0) rows[idx] = r; else rows.push(r);
  write(rows);
  return rows;
}

export function deleteRegion(id: string) {
  write(read().filter((r) => r.id !== id));
}

export function regionForNode(nodeId: string): Region | null {
  return read().find((r) => r.nodeIds.includes(nodeId)) ?? null;
}

export function nodesInRegion(regionId: string): NodeRow[] {
  const r = read().find((x) => x.id === regionId);
  if (!r) return [];
  const set = new Set(r.nodeIds);
  return listNodes().filter((n) => set.has(n.id));
}

export function regionId(name: string): string {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "region";
}
