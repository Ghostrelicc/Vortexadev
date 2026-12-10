/**
 * CONFIRMED-APPLIED state per node — server-durable.
 *
 * Three different "accounts on this node" numbers exist in this panel and they
 * mean genuinely different things:
 *
 *   1. ASSIGNED  — admin intent (account scope + node protocols). Computed in
 *                  the browser from scopeAllowsNode(). Says nothing about
 *                  whether delivery ever succeeded.
 *   2. MIRRORED  — heartbeat/user-sets.server.ts: the set the panel last
 *                  COMPUTED for the node. Durable, but "we intended to ship
 *                  this", not "the node has it".
 *   3. APPLIED   — the node itself confirmed users.apply (or the local apply
 *                  endpoint did). THE only truth about what is live.
 *
 * (3) used to live exclusively in localStorage (`grvpn.node-push-status.v1`),
 * written by whichever browser tab happened to trigger the push. So a second
 * admin, another device, or the same admin after clearing site data saw NO
 * record at all — and every server-rendered surface had to fall back to (1),
 * which reports an account as present on a node even when its push failed.
 * That is why "accounts pushed" and per-node usage looked wrong on some
 * screens and right on others.
 *
 * This store is the durable half: written by pushUsersToNode() at push time,
 * in the same process that got the node's answer, readable by any admin, any
 * tab, and the worker. It does NOT replace (1) or (2) — the UI shows assigned
 * vs pushed side by side so a delivery gap is visible instead of hidden.
 *
 * Two records are kept per node:
 *   • `last`      — the most recent attempt, success or failure (with detail).
 *   • `confirmed` — the last attempt the node actually applied. Counts and
 *                   usernames come from here, so a failed push does not
 *                   inflate the pushed count, and a node that WAS live does
 *                   not read as empty just because the latest retry failed.
 */

import { kvGet, kvPut } from "@/lib/panel-store.server";
import { nodeAliases } from "@/lib/heartbeat/node-alias.server";


const KEY = "nodeApplied.v1";

export interface AppliedUsers {
  xray: string[];
  ssh: string[];
  zivpn: string[];
}

export interface AppliedAttempt {
  ok: boolean;
  applied: boolean;
  mirrored: boolean;
  held?: boolean;
  detail: string;
  at: number;
  counts: { xray: number; ssh: number; zivpn: number };
}

export interface NodeAppliedRow {
  /** Most recent push attempt to this node, whatever its outcome. */
  last: AppliedAttempt;
  /** Last push the NODE confirmed. Absent until one ever succeeded. */
  confirmed?: {
    at: number;
    counts: { xray: number; ssh: number; zivpn: number };
    users: AppliedUsers;
    /** Account ids/uuids in the confirmed set, so the account pages can ask
     *  "is THIS account live on that node" without matching on usernames. */
    accountIds: string[];
  };
}

const emptyUsers = (): AppliedUsers => ({ xray: [], ssh: [], zivpn: [] });

function readAll(): Record<string, NodeAppliedRow> {
  const raw = kvGet(KEY);
  return raw && typeof raw === "object" ? (raw as Record<string, NodeAppliedRow>) : {};
}

export function readAllNodeApplied(): Record<string, NodeAppliedRow> {
  return readAll();
}

/**
 * Every name one physical node answers to (registry label, stable uuid, and
 * the name the agent beats under — see node-alias.server).
 *
 * A push is recorded under the registry row id, while the node's own heartbeat
 * confirms under the id the AGENT reports. When those differ the card never saw
 * the confirmation and kept warning "N assigned accounts not delivered".
 */
function aliasesFor(nodeId: string): string[] {
  return nodeAliases(nodeId);
}


export function readNodeApplied(nodeId: string): NodeAppliedRow | null {
  const all = readAll();
  let best: NodeAppliedRow | null = null;
  for (const key of aliasesFor(nodeId)) {
    const row = all[key];
    if (!row) continue;
    if (!best || (row.last?.at ?? 0) > (best.last?.at ?? 0)) best = row;
  }
  return best;
}

/**
 * Record the outcome of one push.
 *
 * `users`/`accountIds` are only stored when the node CONFIRMED the apply —
 * a mirror write or a failed RPC must never move the confirmed set, or the
 * pushed count would silently become the intended count again.
 */
export function recordNodeApplied(
  nodeId: string,
  attempt: Omit<AppliedAttempt, "at"> & { at?: number },
  set?: { users: AppliedUsers; accountIds: string[] },
): NodeAppliedRow | null {
  const id = String(nodeId ?? "").trim();
  if (!id) return null;
  const all = readAll();
  const previous = readNodeApplied(id) ?? undefined;
  const at = attempt.at ?? Date.now();
  const row: NodeAppliedRow = {
    last: {
      ok: attempt.ok === true,
      applied: attempt.applied === true,
      mirrored: attempt.mirrored === true,
      ...(attempt.held ? { held: true } : {}),
      detail: attempt.detail || (attempt.ok ? "synced" : "push failed"),
      at,
      counts: attempt.counts ?? { xray: 0, ssh: 0, zivpn: 0 },
    },
    ...(previous?.confirmed ? { confirmed: previous.confirmed } : {}),
  };
  if (attempt.applied === true) {
    const users = set?.users ?? emptyUsers();
    row.confirmed = {
      at,
      counts: attempt.counts ?? { xray: 0, ssh: 0, zivpn: 0 },
      users: {
        xray: users.xray ?? [],
        ssh: users.ssh ?? [],
        zivpn: users.zivpn ?? [],
      },
      accountIds: set?.accountIds ?? [],
    };
  }
  // File the outcome under every alias, so whichever name the UI (registry id)
  // or the node (agent-reported id/uuid) asks with finds the same record.
  for (const key of aliasesFor(id)) all[key] = row;
  try {
    kvPut(KEY, all);
  } catch {
    /* durable store unavailable — the push itself still happened */
  }
  return row;
}

/**
 * Confirm a set from the node's own heartbeat ack.
 *
 * A push that could not be RPC'd (node not paired yet, cert re-pin, transient
 * network) is only mirrored: `applied` stays false, so the card kept reading
 * "N assigned accounts not delivered" FOREVER even after the node pulled the
 * set on its next heartbeat and really applied it. The beat carries the
 * node's current `usersRev`; when it matches the mirrored revision the node
 * has the set — that IS a confirmation, so record it.
 *
 * Writes only when the confirmed set actually changes, so a beat every few
 * seconds does not hammer the durable store.
 */
export function confirmAppliedFromHeartbeat(
  nodeId: string,
  fullSet: {
    xray?: Array<Record<string, unknown>>;
    ssh?: Array<Record<string, unknown>>;
    zivpn?: Array<Record<string, unknown>>;
  },
  failed?: { xray?: unknown; ssh?: unknown; zivpn?: unknown } | null,
): void {
  const id = String(nodeId ?? "").trim();
  if (!id) return;
  // Accounts the node reported it could not create are excluded from the
  // confirmed set, so exactly those (and only those) read as undelivered.
  const failedNames = (plane: "xray" | "ssh" | "zivpn") => {
    const raw = failed?.[plane];
    return new Set(
      (Array.isArray(raw) ? raw : []).map((n) => String(n ?? "").trim().toLowerCase()).filter(Boolean),
    );
  };
  const keep = (plane: "xray" | "ssh" | "zivpn") => {
    const drop = failedNames(plane);
    const list = fullSet[plane] ?? [];
    return drop.size ? list.filter((e) => !drop.has(String(e?.username ?? "").trim().toLowerCase())) : list;
  };
  const set = { xray: keep("xray"), ssh: keep("ssh"), zivpn: keep("zivpn") };
  const failedList = [...failedNames("xray"), ...failedNames("ssh"), ...failedNames("zivpn")];
  const names = (list?: Array<Record<string, unknown>>) =>
    (list ?? []).map((e) => String(e?.username ?? "").trim()).filter(Boolean);
  const users: AppliedUsers = {
    xray: names(set.xray),
    ssh: names(set.ssh),
    zivpn: names(set.zivpn),
  };
  const ids = new Set<string>();
  for (const e of [...(set.xray ?? []), ...(set.ssh ?? []), ...(set.zivpn ?? [])]) {
    const aid = String(e?.accountId ?? "").trim();
    const uuid = String(e?.uuid ?? "").trim();
    if (aid) ids.add(aid);
    if (uuid) ids.add(uuid);
  }
  const counts = { xray: users.xray.length, ssh: users.ssh.length, zivpn: users.zivpn.length };
  const prevRow = readNodeApplied(id);
  const prev = prevRow?.confirmed;
  const same = (a: string[], b: string[]) =>
    a.length === b.length && [...a].sort().join("\u0000") === [...b].sort().join("\u0000");
  const failedDetail = failedList.length
    ? `node could not create ${failedList.length} account(s): ${failedList.join(", ")}`
    : "";
  const prevFailedDetail = prevRow?.last && prevRow.last.ok === false ? prevRow.last.detail : "";
  if (
    prev &&
    failedDetail === (prevFailedDetail.startsWith("node could not create") ? prevFailedDetail : "") &&
    same(prev.users.xray, users.xray) &&
    same(prev.users.ssh, users.ssh) &&
    same(prev.users.zivpn, users.zivpn) &&
    same(prev.accountIds ?? [], [...ids])
  ) {
    return;
  }
  recordNodeApplied(
    id,
    {
      ok: failedList.length === 0,
      applied: true,
      mirrored: true,
      detail: failedDetail || `confirmed by node heartbeat x${counts.xray}/s${counts.ssh}/z${counts.zivpn}`,
      counts,
    },
    { users, accountIds: [...ids] },
  );
}

/** Drop a node's record (node deleted from the registry). */
export function forgetNodeApplied(nodeId: string): void {
  const all = readAll();
  const keys = aliasesFor(nodeId).filter((k) => k in all);
  if (!keys.length) return;
  for (const key of keys) delete all[key];
  try {
    kvPut(KEY, all);
  } catch { /* best effort */ }
}

/** How many distinct accounts are CONFIRMED live on a node. */
export function appliedAccountCount(row: NodeAppliedRow | null | undefined): number {
  const c = row?.confirmed;
  if (!c) return 0;
  // Per protocol, exactly as the node cards count "assigned": an SSH login and
  // an Xray client sharing a username are two real users on that box.
  return (
    new Set(c.users.xray).size + new Set(c.users.ssh).size + new Set(c.users.zivpn).size
  );
}
