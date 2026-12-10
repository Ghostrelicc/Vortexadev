// Deleted-node tombstones.
//
// Deleting a node in the panel wiped the row and the server snapshot, but the
// box itself keeps running its agent and keeps POSTing heartbeats every few
// seconds. The panel's discovery loop then re-created the row from that beat,
// so the node "came back" a moment after every delete.
//
// A tombstone records the delete. While it stands:
//   * the heartbeat endpoint refuses beats for that node id (410),
//   * the panel never rediscovers it.
//
// It clears automatically when the box is genuinely re-enrolled: a fresh
// install reports a NEW stable node uuid, and an admin re-adding the node in
// the panel (nodes.v1 write) revives the id explicitly.

import { kvGet, kvPut } from "./panel-store.server";

const KEY = "deletedNodes.v1";
const MAX = 500;

export type Tombstone = { at: number; uuid: string };

type Table = Record<string, Tombstone>;

const g = globalThis as unknown as { __nodeTombstones?: Table | null };

function load(): Table {
  if (g.__nodeTombstones) return g.__nodeTombstones;
  const raw = kvGet(KEY);
  const out: Table = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
      const row = (v ?? {}) as { at?: unknown; uuid?: unknown };
      out[id] = { at: Number(row.at) || 0, uuid: String(row.uuid ?? "") };
    }
  }
  g.__nodeTombstones = out;
  return out;
}

function save(table: Table): void {
  // Keep the table bounded — oldest tombstones fall off first.
  const ids = Object.keys(table);
  if (ids.length > MAX) {
    ids.sort((a, b) => (table[a]?.at ?? 0) - (table[b]?.at ?? 0));
    for (const id of ids.slice(0, ids.length - MAX)) delete table[id];
  }
  g.__nodeTombstones = table;
  kvPut(KEY, Object.keys(table).length ? table : null);
}

export function tombstoneNode(nodeId: string, uuid = ""): void {
  if (!nodeId) return;
  const table = load();
  table[nodeId] = { at: Date.now(), uuid: String(uuid || "") };
  save(table);
}

export function getTombstone(nodeId: string): Tombstone | null {
  return load()[nodeId] ?? null;
}

export function isNodeTombstoned(nodeId: string): boolean {
  return !!load()[nodeId];
}

/** Un-delete: the id is legitimately in service again. */
export function reviveNode(nodeId: string): void {
  const table = load();
  if (!table[nodeId]) return;
  delete table[nodeId];
  save(table);
}

export function reviveNodes(ids: string[]): void {
  const table = load();
  let touched = false;
  for (const id of ids) if (table[id]) { delete table[id]; touched = true; }
  if (touched) save(table);
}

export function listTombstones(): Table {
  return { ...load() };
}
