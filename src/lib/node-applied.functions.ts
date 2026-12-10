// Read side of the server-durable "confirmed applied" store.
//
// The panel UI used to answer "how many accounts are pushed to this node?" from
// two unreliable sources: the browser-local push-status store (invisible to any
// other admin, device or process) and the scope-based "assigned" count (admin
// intent — it reports an account as present on a node even when its delivery
// failed). This server function exposes the one durable record written by
// pushUsersToNode() at push time, so every surface can read the same number.

import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

export interface AppliedNodeReport {
  nodeId: string;
  /** Distinct accounts the NODE confirmed, per protocol plane. */
  pushed: number;
  counts: { xray: number; ssh: number; zivpn: number };
  users: { xray: string[]; ssh: string[]; zivpn: string[] };
  /** Account ids AND uuids in the confirmed set. */
  accountIds: string[];
  /** When the node last confirmed a set (0 = never). */
  confirmedAt: number;
  /** Most recent attempt, whatever its outcome. */
  last: {
    ok: boolean;
    applied: boolean;
    mirrored: boolean;
    held: boolean;
    detail: string;
    at: number;
    counts: { xray: number; ssh: number; zivpn: number };
  } | null;
  /**
   * The set the panel currently holds for this node (server-durable mirror).
   *
   * Without this, every "delivery" surface depended on a CONFIRMED record that
   * only exists once a node echoes the revision back. A panel restart, a node
   * that never echoes, or simply a second browser left the card empty ("Not
   * pushed yet" / "No config signalled") and the node cards warning "N assigned
   * accounts not delivered" for accounts the box is really serving.
   *
   * `ackedAt` is the node's last heartbeat AFTER the mirror was written — at
   * that point the node has pulled (or already had) this exact set, so it
   * counts as delivered even when no explicit confirmation was recorded.
   */
  mirrored: {
    at: number;
    ackedAt: number;
    counts: { xray: number; ssh: number; zivpn: number };
    users: { xray: string[]; ssh: string[]; zivpn: string[] };
    accountIds: string[];
  } | null;
}

export const getNodeAppliedReport = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ nodes: AppliedNodeReport[]; fleetPushed: number }> => {
    const { requireAdmin } = await import("@/lib/panel-security");
    const denied = requireAdmin(getRequest());
    if (denied) throw denied;
    const { readAllNodeApplied, readNodeApplied, appliedAccountCount } = await import(
      "@/lib/node-applied-store.server"
    );
    const { readNodeUserSet } = await import("@/lib/heartbeat/user-sets.server");
    const { kvGet } = await import("@/lib/panel-store.server");

    const all = readAllNodeApplied();

    // Every key a surface might look the node up by: the durable push records,
    // plus both names of every registry row (label id and stable uuid).
    const keys = new Set<string>(Object.keys(all));
    const registry: Array<{ id?: string; uuid?: string }> = Array.isArray(
      kvGet("panel:kv:nodes.v1"),
    )
      ? (kvGet("panel:kv:nodes.v1") as Array<{ id?: string; uuid?: string }>)
      : [];
    for (const row of registry) {
      for (const name of [row?.id, row?.uuid]) {
        const key = String(name ?? "").trim();
        if (key) keys.add(key);
      }
    }
    const mirroredFor = (key: string): AppliedNodeReport["mirrored"] => {
      type Stored = { rev: string; users: Record<string, unknown>; at: number };
      let set: Stored | null = null;
      try {
        set = (readNodeUserSet(key) as unknown as Stored | null) ?? null;
      } catch {
        set = null;
      }
      if (!set) return null;
      const stored = set;
      const plane = (name: "xray" | "ssh" | "zivpn") =>
        ((stored.users as Record<string, Array<Record<string, unknown>>>)?.[name] ?? []);
      const names = (name: "xray" | "ssh" | "zivpn") =>
        plane(name)
          .map((e) => String(e?.username ?? "").trim())
          .filter(Boolean);
      const ids = new Set<string>();
      for (const entry of [...plane("xray"), ...plane("ssh"), ...plane("zivpn")]) {
        for (const candidate of [entry?.accountId, entry?.uuid]) {
          const value = String(candidate ?? "").trim();
          if (value) ids.add(value);
        }
      }
      const users = { xray: names("xray"), ssh: names("ssh"), zivpn: names("zivpn") };
      const at = Number(stored.at) || 0;
      return {
        at,
        // Actual revision acknowledgements are recorded in the confirmed set.
        // A heartbeat after a mirror write may still be applying or failing it.
        ackedAt: 0,
        counts: { xray: users.xray.length, ssh: users.ssh.length, zivpn: users.zivpn.length },
        users,
        accountIds: [...ids],
      };
    };

    const nodes: AppliedNodeReport[] = [...keys].map((nodeId) => {
      const row = readNodeApplied(nodeId) ?? all[nodeId];
      const c = row?.confirmed;
      return {
        nodeId,
        mirrored: mirroredFor(nodeId),
        pushed: appliedAccountCount(row),
        counts: c?.counts ?? { xray: 0, ssh: 0, zivpn: 0 },
        users: c?.users ?? { xray: [], ssh: [], zivpn: [] },
        accountIds: c?.accountIds ?? [],
        confirmedAt: c?.at ?? 0,
        last: row?.last
          ? {
              ok: row.last.ok === true,
              applied: row.last.applied === true,
              mirrored: row.last.mirrored === true,
              held: row.last.held === true,
              detail: row.last.detail ?? "",
              at: row.last.at ?? 0,
              counts: row.last.counts ?? { xray: 0, ssh: 0, zivpn: 0 },
            }
          : null,
      };
    });
    // Fleet-wide "actually live" total: the sum of every node's confirmed set.
    const fleetPushed = nodes.reduce((n, r) => n + r.pushed, 0);
    return { nodes, fleetPushed };
  },
);
