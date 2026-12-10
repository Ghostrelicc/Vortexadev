import { rev, userSetSeq, userSets } from "@/lib/heartbeat/state.server";
import { nodeAliases } from "@/lib/heartbeat/node-alias.server";
import type { NodeUserSet } from "@/lib/heartbeat/types";
import { persist } from "@/lib/panel-store.server";


export function cleanUsers(users: Partial<NodeUserSet>): NodeUserSet {
  const out: NodeUserSet = {
    xray: Array.isArray(users.xray) ? users.xray.slice(0, 5000) : [],
    ssh: Array.isArray(users.ssh) ? users.ssh.slice(0, 5000) : [],
    zivpn: Array.isArray(users.zivpn) ? users.zivpn.slice(0, 5000) : [],
    policy: users.policy && typeof users.policy === "object" ? users.policy : null,
  };
  // Only present when the node has WireGuard accounts, so sets without them
  // keep their previous shape.
  if (Array.isArray(users.wireguard) && users.wireguard.length) {
    out.wireguard = users.wireguard.slice(0, 5000);
  }
  if (Array.isArray(users.mtproto) && users.mtproto.length) {
    out.mtproto = users.mtproto.slice(0, 5000);
  }
  return out;
}

/**
 * Every name one physical node answers to.
 *
 * THE "fresh node stays on 'queued for first heartbeat'" BUG. The pending set
 * was filed under the panel registry row id, while the heartbeat handler looked
 * it up under the id the AGENT reports (its label, or its stable uuid). When
 * those two names differ, the beat found nothing pending and the only delivery
 * path left was a direct RPC — which is exactly what pressing "Force re-pin"
 * did by hand. Resolving aliases makes the first beat deliver the set.
 *
 * The alias index (node-alias.server) also bridges a hand-created registry row
 * to the name the agent actually beats under, by matching their address.
 */
function aliasesFor(nodeId: string): string[] {
  return nodeAliases(nodeId);
}


export function writeNodeUserSet(
  nodeId: string,
  users: Partial<NodeUserSet>,
): { rev: string; users: NodeUserSet } {
  userSetSeq.v += 1;
  const next = { rev: `${Date.now()}-${userSetSeq.v}`, users: cleanUsers(users), at: Date.now() };
  // Mirror under every name this node answers to, so a heartbeat that arrives
  // under the label (or under the uuid) finds the same pending set.
  for (const key of aliasesFor(nodeId)) {
    userSets.set(key, next);
    try {
      persist.saveUserSet(key, next);
    } catch {
      /* memory-only environment */
    }
  }
  rev.v += 1;
  return { rev: next.rev, users: next.users };
}

type StoredSet = { rev: string; users: NodeUserSet; at: number };

function readOne(key: string): StoredSet | null {
  const mem = userSets.get(key) ?? null;
  let disk: StoredSet | null = null;
  try {
    disk = (persist.readUserSet(key) as StoredSet | null) ?? null;
  } catch {
    disk = null;
  }
  if (!disk) return mem;
  if (!mem || (Number(disk.at) || 0) > (Number(mem.at) || 0)) {
    return { rev: String(disk.rev), users: cleanUsers(disk.users ?? {}), at: Number(disk.at) || 0 };
  }
  return mem;
}

/**
 * Newest known user set for a node, across memory, the durable store and every
 * alias of the node.
 *
 * The panel runs more than one process (web + worker) and durable state is
 * hydrated at boot, so the process answering a node's heartbeat may not hold
 * the set the process that saved the account wrote. Consult disk as well, and
 * cache the winner back under the requested key.
 */
export function readNodeUserSet(nodeId: string): StoredSet | null {
  let best: StoredSet | null = null;
  for (const key of aliasesFor(nodeId)) {
    const row = readOne(key);
    if (!row) continue;
    if (!best || (Number(row.at) || 0) > (Number(best.at) || 0)) best = row;
  }
  if (best) userSets.set(String(nodeId ?? "").trim(), best);
  return best;
}
