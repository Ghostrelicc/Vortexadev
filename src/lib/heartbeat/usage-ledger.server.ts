import { canonicalAccount } from "@/lib/heartbeat/account-identity.server";
import { archivedByNode, retiredRawSeen, sshRawSeen, userTotals, userTotalsByProto } from "@/lib/heartbeat/state.server";
import type { ProtoLedger, RawProtoSplit, RetiredSplit, SshRawSplit } from "@/lib/heartbeat/types";
import { num } from "@/lib/heartbeat/util.server";
import { kvGet, kvPut, persist } from "@/lib/panel-store.server";
import { combinedFromProto, directionalGain, mergeCombinedLedger, mergeProtoLedger } from "@/lib/usage-ledger";

export function readSshRawBaseline(nodeId: string): Record<string, SshRawSplit> {
  const cached = sshRawSeen.get(nodeId);
  if (cached) return cached;
  const stored = kvGet(`sshRaw.v1.${nodeId}`);
  const clean: Record<string, SshRawSplit> = {};
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const [user, value] of Object.entries(stored as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const split = value as Record<string, unknown>;
      clean[user] = {
        down: Math.max(0, Number(split.down) || 0),
        up: Math.max(0, Number(split.up) || 0),
      };
    }
  }
  // Leftover from the account-identity work: this watermark file was written
  // when the SSH plane was keyed by the OS/panel USERNAME, while the ledger is
  // now keyed by the canonical account UUID. Reading the legacy keys verbatim
  // made the first post-upgrade report look like a "first sighting" of the
  // UUID row and credit the whole lifetime again (double-billed SSH usage).
  // Fold every alias onto its canonical key, keeping the highest watermark.
  const canon: Record<string, SshRawSplit> = {};
  let migrated = false;
  for (const [user, split] of Object.entries(clean)) {
    const key = canonicalAccount(user);
    if (!key) continue;
    if (key !== user) migrated = true;
    const prev = canon[key];
    canon[key] = prev
      ? { down: Math.max(prev.down, split.down), up: Math.max(prev.up, split.up) }
      : split;
  }
  sshRawSeen.set(nodeId, canon);
  if (migrated) kvPut(`sshRaw.v1.${nodeId}`, canon);
  return canon;
}

export function deleteSshRawBaseline(nodeId: string): void {
  sshRawSeen.delete(nodeId);
  kvPut(`sshRaw.v1.${nodeId}`, null);
}

export function readRetiredRaw(nodeId: string): Record<string, RawProtoSplit> {
  const cached = retiredRawSeen.get(nodeId);
  if (cached) return cached;
  const stored = kvGet(`retiredRaw.v1.${nodeId}`);
  const clean: Record<string, RawProtoSplit> = {};
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const [user, value] of Object.entries(stored as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const split = value as Record<string, unknown>;
      clean[user] = {
        xray: Math.max(0, Number(split.xray) || 0),
        ssh: Math.max(0, Number(split.ssh) || 0),
        zivpn: Math.max(0, Number(split.zivpn) || 0),
      };
    }
  }
  retiredRawSeen.set(nodeId, clean);
  return clean;
}

export function writeRetiredRaw(nodeId: string, rows: Record<string, RawProtoSplit>): void {
  retiredRawSeen.set(nodeId, rows);
  kvPut(`retiredRaw.v1.${nodeId}`, Object.keys(rows).length ? rows : null);
}

export function deleteRetiredRaw(nodeId: string): void {
  retiredRawSeen.delete(nodeId);
  kvPut(`retiredRaw.v1.${nodeId}`, null);
}

/** Record the raw cumulative each node currently attributes to these usernames,
 *  so a later report of the same figure credits nothing to their successor. */
export function retainRetiredRawUsers(names: Set<string>, plane?: "xray" | "ssh" | "zivpn"): void {
  for (const nodeId of new Set([...userTotalsByProto.keys(), ...retiredRawSeen.keys()])) {
    const ledger = userTotalsByProto.get(nodeId) ?? {};
    const baseline = readRetiredRaw(nodeId);
    let touched = false;
    for (const name of names) {
      const row = ledger[name];
      // Panel-side totals are already rebased by any earlier watermark, so the
      // node's raw figure is (stored + previous watermark).
      const prev = baseline[name] ?? { xray: 0, ssh: 0, zivpn: 0 };
      const next: RawProtoSplit = {
        xray: prev.xray + (plane && plane !== "xray" ? 0 : Math.max(0, num(row?.xray))),
        ssh: prev.ssh + (plane && plane !== "ssh" ? 0 : Math.max(0, num(row?.ssh))),
        zivpn: prev.zivpn + (plane && plane !== "zivpn" ? 0 : Math.max(0, num(row?.zivpn))),
      };
      if (next.xray + next.ssh + next.zivpn <= 0) continue;
      baseline[name] = next;
      touched = true;
    }
    if (touched) writeRetiredRaw(nodeId, baseline);
  }
}

/** Subtract the deleted-holder watermark from a node's raw cumulative ledger.
 *  A raw total BELOW the watermark means the node pruned/reset its own row, so
 *  the watermark is dropped and the raw value is trusted from there on. */
export function rebaseAgainstRetired(nodeId: string, incoming: ProtoLedger): ProtoLedger {
  const baseline = readRetiredRaw(nodeId);
  if (!Object.keys(baseline).length) return incoming;
  const planes = ["xray", "ssh", "zivpn"] as const;
  const out: ProtoLedger = {};
  let touched = false;
  for (const [user, split] of Object.entries(incoming)) {
    const mark = baseline[user];
    if (!mark) {
      out[user] = split;
      continue;
    }
    const total = num(split?.xray) + num(split?.ssh) + num(split?.zivpn);
    const markTotal = mark.xray + mark.ssh + mark.zivpn;
    if (total < markTotal) {
      // Node-side reset (agent pruned the deleted row, or state file rebuilt).
      delete baseline[user];
      touched = true;
      out[user] = split;
      continue;
    }
    const rebased: RawProtoSplit = { xray: 0, ssh: 0, zivpn: 0 };
    for (const plane of planes) {
      rebased[plane] = Math.max(0, num(split?.[plane]) - mark[plane]);
    }
    out[user] = rebased;

  }
  if (touched) writeRetiredRaw(nodeId, baseline);
  return out;
}

/** Counter RESETS must not freeze a customer's usage.
 *
 *  A node wipes its per-user Xray counters whenever the user is removed from
 *  the running instance — which is exactly what an IP-limit strike, a quota
 *  cutoff or a config push does. The panel's ledger only ever adopts a HIGHER
 *  cumulative figure (so a wiped node state file can't erase real usage), so
 *  after such a wipe the account's recorded bytes stood still until the fresh
 *  counter climbed back past the old total: usage looked frozen for the whole
 *  strike window and beyond.
 *
 *  This keeps a per-node watermark of the RAW figure each plane last reported
 *  plus a carried OFFSET. When a plane's raw value drops, the previous raw
 *  value is folded into the offset, so the reported total continues from where
 *  it was and the very next byte after the reset is credited immediately.
 *
 *  The SSH plane is deliberately excluded: it is owned by the dedicated
 *  `/api/public/node-ssh-usage` channel and the heartbeat's own `ssh` figure
 *  legitimately lags behind it, which would look like a reset every beat. */
export function rebaseAgainstResets(nodeId: string, incoming: ProtoLedger): ProtoLedger {
  const key = `usageRebase.v1.${nodeId}`;
  const stored = kvGet(key) as
    | { raw?: Record<string, RawProtoSplit>; offset?: Record<string, RawProtoSplit> }
    | null;
  const readSplit = (v: unknown): RawProtoSplit => {
    const o = (v ?? {}) as Record<string, unknown>;
    return { xray: num(o.xray), ssh: num(o.ssh), zivpn: num(o.zivpn) };
  };
  const raw: Record<string, RawProtoSplit> = {};
  const offset: Record<string, RawProtoSplit> = {};
  for (const [user, v] of Object.entries(stored?.raw ?? {})) raw[user] = readSplit(v);
  for (const [user, v] of Object.entries(stored?.offset ?? {})) offset[user] = readSplit(v);

  const planes = ["xray", "zivpn"] as const;
  const out: ProtoLedger = {};
  for (const [user, split] of Object.entries(incoming)) {
    const cur = readSplit(split);
    const prev = raw[user];
    const off = offset[user] ?? { xray: 0, ssh: 0, zivpn: 0 };
    for (const plane of planes) {
      if (prev && cur[plane] < prev[plane]) off[plane] += prev[plane];
    }
    raw[user] = cur;
    offset[user] = off;
    out[user] = {
      xray: cur.xray + off.xray,
      ssh: num(split?.ssh),
      zivpn: cur.zivpn + off.zivpn,
    };
  }
  kvPut(key, { raw, offset });
  return out;
}

/** Forget the reset watermark/offset for a node (node deleted or usage reset). */
export function deleteResetRebase(nodeId: string): void {
  kvPut(`usageRebase.v1.${nodeId}`, null);
}

export function readArchivedForNode(nodeId: string): RetiredSplit {
  const cached = archivedByNode.get(nodeId);
  if (cached) return cached;
  const stored = kvGet(`archivedNode.v1.${nodeId}`) as Partial<RetiredSplit> | null;
  const clean: RetiredSplit = {
    total: Math.max(0, Number(stored?.total) || 0),
    xray: Math.max(0, Number(stored?.xray) || 0),
    ssh: Math.max(0, Number(stored?.ssh) || 0),
    zivpn: Math.max(0, Number(stored?.zivpn) || 0),
  };
  archivedByNode.set(nodeId, clean);
  return clean;
}

export function addArchivedForNode(nodeId: string, add: RetiredSplit): void {
  const cur = readArchivedForNode(nodeId);
  const next: RetiredSplit = {
    total: cur.total + Math.max(0, add.total),
    xray: cur.xray + Math.max(0, add.xray),
    ssh: cur.ssh + Math.max(0, add.ssh),
    zivpn: cur.zivpn + Math.max(0, add.zivpn),
  };
  archivedByNode.set(nodeId, next);
  kvPut(`archivedNode.v1.${nodeId}`, next);
}

export function deleteArchivedForNode(nodeId: string): void {
  archivedByNode.delete(nodeId);
  kvPut(`archivedNode.v1.${nodeId}`, null);
}

export function readArchivedByNode(): Record<string, RetiredSplit> {
  const out: Record<string, RetiredSplit> = {};
  for (const [nodeId, split] of archivedByNode) {
    if (split.total > 0) out[nodeId] = { ...split };
  }
  return out;
}

/** Keep the raw SSH counter high-watermark of a DELETED username on every node.
 *
 *  Dropping it (what we used to do) is what made a recreated account inherit
 *  the old user's traffic: the node's SSH reporter is cumulative and keeps
 *  reporting the old lifetime total for a few seconds until the panel's user
 *  push reaches it and it wipes its own counters. With no baseline the panel
 *  saw "first report of this user, ledger empty" and credited that whole
 *  lifetime again to the brand-new account.
 *
 *  Keeping the watermark is safe in both directions:
 *   • a stale report repeats totals <= the watermark  -> credits nothing,
 *   • a node that really wiped its counters reports LOWER totals -> the
 *     rebase branch in ingestSshUsage credits the new bytes in full.
 *
 *  The panel-side ledger for the name is still deleted by the caller, so the
 *  recreated account starts from zero usage. */
export function retainSshRawBaselineUsers(names: Set<string>): void {
  for (const nodeId of new Set([...sshRawSeen.keys(), ...userTotals.keys()])) {
    const baseline = readSshRawBaseline(nodeId);
    let touched = false;
    for (const rawName of names) {
      const name = canonicalAccount(rawName) || rawName;
      // A name the node never reported gets a zero watermark, so the first
      // post-delete report is measured as a gain from zero rather than being
      // adopted wholesale as a "first sighting" lifetime.
      if (baseline[name] !== undefined) continue;
      baseline[name] = { down: 0, up: 0 };
      touched = true;
    }
    sshRawSeen.set(nodeId, baseline);
    if (touched) kvPut(`sshRaw.v1.${nodeId}`, baseline);
  }
}

export function cleanProtoLedger(raw: unknown): ProtoLedger | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: ProtoLedger = {};
  for (const [userRaw, splitRaw] of Object.entries(raw as Record<string, unknown>)) {
    const user = String(userRaw ?? "").trim();
    if (!user || !splitRaw || typeof splitRaw !== "object" || Array.isArray(splitRaw)) continue;
    const split = splitRaw as { xray?: unknown; ssh?: unknown; zivpn?: unknown };
    out[user] = {
      xray: num(split.xray),
      ssh: num(split.ssh),
      zivpn: num(split.zivpn),
    };
  }
  return Object.keys(out).length ? out : null;
}

/** Applies a node's cumulative per-user ledger and reports how much each user
 *  actually GAINED as a result. That gain — not the beat's self-reported
 *  `userDelta` — is the only safe input for the time series and the usage
 *  journal: a retried/duplicated beat re-sends the same cumulative totals, so
 *  the diff is zero and nothing gets billed twice. Trusting `userDelta` there
 *  is what turned ~90 MB of real traffic into ~210 MB on the usage cards. */
export function applyCumulativeUserTotals(
  nodeId: string,
  raw: unknown,
  rawDirectional?: unknown,
): { gained: Record<string, number>; gainedDown: Record<string, number>; gainedUp: Record<string, number> } | null {
  const cleaned = cleanProtoLedger(raw);
  if (!cleaned) return null;
  // Strip anything a deleted holder of the same username had already run up on
  // this node, so a recreated account never inherits its predecessor's usage.
  // Then let a node-side counter WIPE (ban / quota drop / config push) carry
  // the previous total forward, so recorded usage keeps climbing from the next
  // byte instead of freezing until the fresh counter catches up.
  const incoming = rebaseAgainstResets(nodeId, rebaseAgainstRetired(nodeId, cleaned));


  const beforeCombined = userTotals.get(nodeId) ?? {};

  const nextProto = mergeProtoLedger(
    userTotalsByProto.get(nodeId) ?? {},
    incoming,
  ) as ProtoLedger;
  userTotalsByProto.set(nodeId, nextProto);
  persist.saveUserTotalsByProto(nodeId, nextProto);

  const nextCombined = mergeCombinedLedger(
    userTotals.get(nodeId) ?? {},
    // Derive from the MERGED per-plane ledger, not from the beat alone: the
    // beat's `ssh` figure lags the dedicated SSH channel, so using it here
    // would make the combined total dip after every heartbeat.
    combinedFromProto(nextProto),
  );

  userTotals.set(nodeId, nextCombined);
  persist.saveUserTotals(nodeId, nextCombined);

  const gained: Record<string, number> = {};
  for (const [user, total] of Object.entries(nextCombined)) {
    const grew = num(total) - num((beforeCombined as Record<string, unknown>)[user]);
    if (grew > 0) gained[user] = grew;
  }
  const gainedDown: Record<string, number> = {};
  const gainedUp: Record<string, number> = {};
  const watermarkKey = `userDirectionalRaw.v1.${nodeId}`;
  const stored = kvGet(watermarkKey);
  const previous = stored && typeof stored === "object" && !Array.isArray(stored)
    ? stored as Record<string, { down?: number; up?: number }>
    : {};
  const next = { ...previous };
  if (rawDirectional && typeof rawDirectional === "object" && !Array.isArray(rawDirectional)) {
    for (const [rawUser, value] of Object.entries(rawDirectional as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const user = canonicalAccount(rawUser);
      if (!user) continue;
      const split = value as Record<string, unknown>;
      const down = Math.max(0, num(split.down));
      const up = Math.max(0, num(split.up));
      const before = previous[user];
      // First sighting establishes a watermark, but if the cumulative ledger
      // grew on this same beat the direction still has to come from this
      // cumulative directional snapshot. Falling back to an absent/replayed
      // userDelta split left accrueSeries with a direction-less total, so a
      // later disconnect could apply the account's old mix and move upload
      // bytes into download history.
      const g = directionalGain(before, { down, up });
      gainedDown[user] = g.down;
      gainedUp[user] = g.up;
      next[user] = { down, up };
    }
    kvPut(watermarkKey, next);
  }
  return { gained, gainedDown, gainedUp };
}
