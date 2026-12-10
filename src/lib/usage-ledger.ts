// Cumulative per-node / per-user usage ledger maths.
//
// Extracted from the heartbeat route so the accounting rules that decide
// "does this heartbeat raise, keep or lower a customer's recorded usage?"
// can be tested directly. Three invariants matter to operators:
//
//   1. No reset to zero. A panel restart, an agent update or a wiped node
//      state file must never drop a customer's recorded bytes back to 0.
//   2. No freeze. Once usage is recorded it must keep climbing as the node
//      keeps reporting higher cumulative counters.
//   3. Per node. Each node keeps its own ledger; the fleet figure is the sum,
//      so 600 MB on node A + 400 MB on node B reads as 1000 MB.

export type ProtoSplit = { xray?: number; ssh?: number; zivpn?: number };
export type ProtoLedger = Record<string, ProtoSplit>;

export function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function protoTotal(split: ProtoSplit | undefined): number {
  return num(split?.xray) + num(split?.ssh) + num(split?.zivpn);
}

export function combinedFromProto(ledger: ProtoLedger): Record<string, number> {
  return Object.fromEntries(
    Object.entries(ledger).map(([user, split]) => [user, protoTotal(split)]),
  );
}

/** Should an incoming cumulative total replace what the panel already has?
 *
 * Node cumulative totals are the recovery source after a panel restart. They
 * may legitimately be lower after corrected node-side accounting fixes old
 * proxy/NIC over-counts, but a missing node state file after update/restart
 * must never erase real customer usage back to 0. */
export function shouldAdoptCumulative(previous: number, incomingTotal: number): boolean {
  if (previous <= 0) return true;
  if (incomingTotal <= 0) return false;
  if (incomingTotal >= previous) return true;
  // Corrected accounting can legitimately cut an old over-count sharply. A
  // tiny replacement is instead the signature of a wiped node state file.
  // Keep that reset guard while allowing a substantive corrected baseline.
  const RESET_FLOOR = 16 * 1024 * 1024;
  return incomingTotal >= RESET_FLOOR;
}

/** Merge an incoming cumulative per-proto ledger into the stored one.
 *
 * Per PLANE, not per user total. SSH is reported on its own channel
 * (`/api/public/node-ssh-usage`) while the heartbeat carries Xray/ZIVPN, so a
 * heartbeat whose `ssh` figure lags the dedicated SSH plane must not drag the
 * recorded SSH bytes back down (and vice-versa for Xray). Each plane adopts
 * the incoming value only under its own cumulative rule. */
export function mergeProtoLedger(prev: ProtoLedger, incoming: ProtoLedger): ProtoLedger {
  const next: ProtoLedger = { ...prev };
  const planes = ["xray", "ssh", "zivpn"] as const;
  for (const [user, split] of Object.entries(incoming)) {
    const before = prev[user] ?? {};
    const merged: ProtoSplit = { ...before };
    for (const plane of planes) {
      const was = num(before[plane]);
      const now = num(split?.[plane]);
      merged[plane] = shouldAdoptCumulative(was, now) ? now : was;
    }
    next[user] = merged;
  }
  return next;
}


/** Merge an incoming cumulative combined ledger into the stored one. */
export function mergeCombinedLedger(
  prev: Record<string, number>,
  incoming: Record<string, number>,
): Record<string, number> {
  const next = { ...prev };
  for (const [user, total] of Object.entries(incoming)) {
    if (shouldAdoptCumulative(num(prev[user]), num(total))) next[user] = num(total);
  }
  return next;
}

/** Per-direction cumulative diff.
 *
 * Each direction is diffed against ITS OWN watermark — never against the other
 * direction and never via a combined total that is re-split by the current
 * down:up ratio. Re-splitting is what moved a stalled upload's bytes into
 * download when a session dropped.
 *
 * A counter that goes BACKWARDS (agent restart, xray-stats wipe, node
 * rebuild) is a counter reset: the gain is 0 and the caller stores the new
 * value as the fresh baseline. Crediting the post-reset value (what this used
 * to do) turned every agent restart into brand-new traffic. */
export function directionalGain(
  previous: { down?: number; up?: number } | undefined,
  current: { down?: number; up?: number },
): { down: number; up: number } {
  const down = num(current.down);
  const up = num(current.up);
  if (!previous) return { down, up };
  const pd = num(previous.down);
  const pu = num(previous.up);
  return {
    down: down >= pd ? down - pd : 0,
    up: up >= pu ? up - pu : 0,
  };
}
