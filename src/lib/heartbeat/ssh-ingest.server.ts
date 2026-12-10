import { canonicalAccount, resolveAccountStrict } from "@/lib/heartbeat/account-identity.server";
import { recordUserIps } from "@/lib/heartbeat/ip-enforcement.server";
import { recordOwnershipEvent } from "@/lib/heartbeat/ownership-log.server";
import { beats, rev, sshRawSeen, userTotals, userTotalsByProto } from "@/lib/heartbeat/state.server";
import { accrueSeries } from "@/lib/heartbeat/usage-hourly.server";
import { readSshRawBaseline } from "@/lib/heartbeat/usage-ledger.server";
import { num } from "@/lib/heartbeat/util.server";
import { kvGet, kvPut, persist } from "@/lib/panel-store.server";

// ─────────────────────────────────────────────────────────────────────────
// SSH usage ingest (see src/routes/api/public/node-ssh-usage.ts)
//
// Xray usage arrives on the heartbeat because Xray hands the node authoritative
// cumulative counters. SSH has no such API on the node: its bytes are per-TCP
// kernel counters that vanish with the connection, and shipping them as a delta
// inside the heartbeat meant every skipped / rejected / lost beat destroyed
// them for good — which is why SSH stayed frozen while Xray kept climbing.
//
// The node now reports SSH separately and CUMULATIVELY. Here we merge that one
// plane into the same per-node ledger the heartbeat feeds, so the panel is the
// only place the two planes are added together. Idempotent by construction: a
// replayed report re-sends the same totals, so the gain is zero.
// ─────────────────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RawSplit = { down?: number; up?: number };

/** Unresolved SSH reports are PARKED, not dropped-and-forgotten.
 *
 *  `resolveAccountStrict()` cannot map a key while the node's user set is stale:
 *  an account renamed, an account scoped to the node a moment ago (before the
 *  users-push landed), or the 5 s identity cache expiring mid-burst. Writing it
 *  under its raw username created a second, permanent series next to the
 *  account's UUID row — the same bytes billed twice, for good. Holding it here
 *  keeps the traffic recoverable: the moment the username resolves it is merged
 *  into the real account row and the parked copy is deleted. */
function pendingKey(nodeId: string) { return `heartbeat.pendingSsh.v1.${nodeId}`; }

function readPending(nodeId: string): Record<string, RawSplit> {
  const raw = kvGet(pendingKey(nodeId));
  return raw && typeof raw === "object" ? (raw as Record<string, RawSplit>) : {};
}

/** Merge any username-keyed row that NOW resolves into its canonical account row
 *  and delete the alias. Retroactively repairs accounts already inflated by an
 *  earlier alias leak, with no fleet-wide agent upgrade required. */
function reconcileAliasKeys(nodeId: string): boolean {
  const combined = userTotals.get(nodeId);
  const protoLedger = userTotalsByProto.get(nodeId);
  let changed = false;
  for (const key of Object.keys(combined ?? {})) {
    if (UUID_RE.test(key)) continue;
    const canonical = resolveAccountStrict(key);
    if (!canonical || canonical === key || !UUID_RE.test(canonical)) continue;
    if (combined) {
      combined[canonical] = Math.max(num(combined[canonical]), num(combined[key]));
      delete combined[key];
    }
    if (protoLedger?.[key]) {
      const alias = protoLedger[key]!;
      const cur = protoLedger[canonical] ?? { xray: 0, ssh: 0, zivpn: 0 };
      protoLedger[canonical] = {
        xray: Math.max(num(cur.xray), num(alias.xray)),
        ssh: Math.max(num(cur.ssh), num(alias.ssh)),
        zivpn: Math.max(num(cur.zivpn), num(alias.zivpn)),
      };
      delete protoLedger[key];
    }
    changed = true;
  }
  if (changed) {
    if (combined) { userTotals.set(nodeId, combined); persist.saveUserTotals(nodeId, combined); }
    if (protoLedger) { userTotalsByProto.set(nodeId, protoLedger); persist.saveUserTotalsByProto(nodeId, protoLedger); }
  }
  return changed;
}

export function ingestSshUsage(
  nodeId: string,
  totals: Record<string, { down?: number; up?: number }>,
  ips?: Record<string, string[]>,
  online?: string[],
): { users: number; credited: number } {

  const at = Date.now();
  // Repair pre-existing alias rows first, so a merge below lands on one row.
  reconcileAliasKeys(nodeId);
  // Replay parked reports whose identity has since become resolvable. These are
  // cumulative totals, so the baseline logic below credits only the real gain.
  const pending = readPending(nodeId);
  const incoming: Record<string, RawSplit> = { ...(totals ?? {}) };
  let pendingDirty = false;
  for (const [rawUser, split] of Object.entries(pending)) {
    if (!resolveAccountStrict(rawUser)) continue;
    if (!(rawUser in incoming)) incoming[rawUser] = split;
    delete pending[rawUser];
    pendingDirty = true;
  }
  const protoLedger = userTotalsByProto.get(nodeId) ?? {};
  const combined = userTotals.get(nodeId) ?? {};
  const rawSeen = readSshRawBaseline(nodeId);
  const seriesDelta: Record<string, number> = {};
  const seriesDown: Record<string, number> = {};
  const seriesUp: Record<string, number> = {};
  let credited = 0;
  let touched = 0;
  const unmatched: string[] = [];
  let dirty = false;

  for (const [rawUser, rawSplit] of Object.entries(incoming)) {
    // SSH reports arrive keyed by the OS/panel username on older agents and by
    // the account UUID on current ones — both must resolve to the canonical
    // UUID so the two planes land on the SAME ledger row.
    //
    // A key we cannot resolve is DROPPED, never written under its raw name: a
    // username-keyed fallback row lives forever next to the account's
    // UUID-keyed Xray row, so the identical bytes were counted twice by every
    // per-period usage card (and kept climbing while the account was offline).
    // Unresolved keys land in a diagnostics list instead, so an un-migrated
    // node agent is visible rather than silently corrupting the ledger.
    const user = resolveAccountStrict(rawUser).slice(0, 64);
    if (!user) {
      // Park the cumulative figure so the traffic is not lost: it is merged in
      // on a later report, once the identity index knows this key.
      const parkKey = String(rawUser).slice(0, 64);
      unmatched.push(parkKey);
      if (Object.keys(pending).length < 200) {
        pending[parkKey] = { down: Math.max(0, num(rawSplit?.down)), up: Math.max(0, num(rawSplit?.up)) };
        pendingDirty = true;
      }
      continue;
    }
    const down = Math.max(0, num(rawSplit?.down));
    const up = Math.max(0, num(rawSplit?.up));
    // Bill exactly what crossed the wire: download + upload. This is the
    // figure the host charges bandwidth on, and the two directions are
    // measured independently from the sshd socket counters, so summing them
    // double-counts nothing.
    const lifetime = down + up;
    if (lifetime <= 0) continue;

    // Only the SSH plane is touched: an SSH report must never overwrite the
    // Xray/ZIVPN bytes the heartbeat recorded for the same account.
    const cur = protoLedger[user] ?? { xray: 0, ssh: 0, zivpn: 0 };
    const prevSsh = Math.max(0, num(cur.ssh));
    const prevSplit = rawSeen[user];
    const prevDown = Math.max(0, num(prevSplit?.down));
    const prevUp = Math.max(0, num(prevSplit?.up));
    const prevRaw = prevDown + prevUp;
    const knownRaw = Object.prototype.hasOwnProperty.call(rawSeen, user);

    // Gain is measured against the node's OWN previous raw report, never
    // against the panel's accrued plane. A reinstalled agent restarts its
    // counter from ~0: comparing to the accrued plane made every subsequent
    // report look like a rollback, so SSH stayed frozen for good.
    let gainDown: number;
    let gainUp: number;
    if (!knownRaw) {
      // No raw baseline for this user on this node.
      //   · nothing recorded at all (fresh panel / lost ledger) → adopt and
      //     credit the reported lifetime;
      //   · the panel ALREADY holds SSH bytes for this user (prevSsh > 0) →
      //     the node's counter file was reset (agent restart / reinstall /
      //     node "Update") but the bytes it now replays were already billed.
      //     Crediting the lifetime again is what made an account's usage jump
      //     upward while nobody was even connected. Adopt the baseline and
      //     credit nothing; real traffic is credited from the next report on.
      //     A node whose counter truly restarted reports LESS than the panel
      //     already holds; that case is real new traffic and still credits.
      if (prevSsh > 0 && lifetime >= prevSsh) {
        gainDown = 0;
        gainUp = 0;
      } else {
        gainDown = down;
        gainUp = up;
      }
    } else if (lifetime >= prevRaw) {
      gainDown = Math.max(0, down - prevDown);
      gainUp = Math.max(0, up - prevUp);
    } else {
      // Counter went backwards ⇒ node state was wiped. Rebase: everything the
      // node reports now is new traffic on top of what the panel already has.
      gainDown = down;
      gainUp = up;
    }
    const gain = gainDown + gainUp;
    rawSeen[user] = { down, up };

    const nextSsh = prevSsh + gain;
    protoLedger[user] = { xray: num(cur.xray), ssh: nextSsh, zivpn: num(cur.zivpn) };
    dirty = true;
    if (gain <= 0) continue;
    // Credit only the SSH gain onto the combined total. Never recompute the
    // combined figure from the proto ledger: legacy agents accrue combined
    // bytes without filling the per-proto split, so recomputing would silently
    // erase this node's Xray/ZIVPN history.
    combined[user] = Math.max(
      num(combined[user]) + gain,
      num(cur.xray) + nextSsh + num(cur.zivpn),
    );


    touched += 1;
    credited += gain;

    // Real per-direction gain — never a ratio estimate.
    seriesDelta[user] = gain;
    seriesDown[user] = gainDown;
    seriesUp[user] = gainUp;

    persist.appendUsageEvent({
      // Deterministic per (node, user, panel-side cumulative SSH total): a
      // retried report re-computes the same total, so it can never be billed
      // twice — and a rebased counter still produces a fresh, unique id.
      id: `${nodeId}:ssh:${user}:${nextSsh}`,
      ts: at,
      nodeId: String(nodeId),
      user,
      down: seriesDown[user],
      up: seriesUp[user],
      xray: 0,
      ssh: gain,
      zivpn: 0,
    });
  }

  if (pendingDirty) kvPut(pendingKey(nodeId), pending);
  if (unmatched.length) {
    // Diagnostics only — never accounting. Surfaces node agents still reporting
    // SSH usage under an identity the panel cannot map to an account.
    kvPut(`heartbeat.unmatchedSsh.v1.${nodeId}`, {
      at,
      users: [...new Set(unmatched)].slice(0, 50),
    });
  }

  sshRawSeen.set(nodeId, rawSeen);
  kvPut(`sshRaw.v1.${nodeId}`, rawSeen);
  if (dirty) {
    userTotalsByProto.set(nodeId, protoLedger);
    persist.saveUserTotalsByProto(nodeId, protoLedger);
  }
  if (touched) {
    userTotals.set(nodeId, combined);
    persist.saveUserTotals(nodeId, combined);
    // accrueSeries books these bytes into BOTH the per-user series and this
    // node's hourly bucket. Passing the SSH plane split here replaces the
    // extra accrueSshHourly() call, which was crediting the very same bytes a
    // second time into the node ledger (node page = 2x the account page).
    accrueSeries(
      seriesDelta,
      seriesDown,
      seriesUp,
      nodeId,
      Object.fromEntries(
        Object.entries(seriesDelta).map(([user, gain]) => [user, { ssh: num(gain) }]),
      ),
    );
  }


  const canonIps = ips && typeof ips === "object"
    ? Object.fromEntries(
        Object.entries(ips)
          .map(([k, v]) => [resolveAccountStrict(k), Array.isArray(v) ? v : []] as const)
          .filter(([k]) => !!k),
      )
    : undefined;
  if (canonIps) recordUserIps(nodeId, canonIps, undefined, "ssh");

  // Presence for SSH-only accounts. The SSH plane reports on its own timer, so
  // a user whose only traffic is an SSH tunnel used to be shown as offline (and
  // the speed history read "no traffic recorded yet") whenever the heartbeat
  // that carries `onlineUsers` was skipped by the deep-idle cadence. Fold the
  // SSH reporter's own online list into the node's beat instead.
  const liveUsers = [
    ...new Set([
      ...(Array.isArray(online) ? online : []).map((u) => canonicalAccount(u).slice(0, 64)),
      ...Object.keys(canonIps ?? {}),
      ...Object.keys(seriesDelta),
    ].filter(Boolean)),
  ];
  if (liveUsers.length) {
    const beat = beats.get(nodeId);
    if (beat) {
      beat.onlineUsers = [...new Set([...(beat.onlineUsers ?? []), ...liveUsers])];
      beat.onlineAt = at;
      beat.vpnSessions = Math.max(num(beat.vpnSessions), beat.onlineUsers.length);
      beats.set(nodeId, beat);
    }
  }

  if (touched || liveUsers.length || (ips && Object.keys(ips).length)) rev.v += 1;
  return { users: touched, credited };

}

/** Replace the local/master node's per-user protocol ledger from the panel
 * database. Unlike remote agent counters, these values are already durable and
 * authoritative, so replacement (including a reset to zero) is correct. */
export function syncMasterUserUsage(
  nodeId: string,
  rows: Array<{ accountId?: string; username?: string; protocol?: string; usedBytes?: number }>,
): { users: number; bytes: number; skipped?: string } {
  // Item #1b: record the ownership decision for every master-usage post so it
  // can be compared against the node's own beats (see ownership-log.server.ts).
  const liveBeat = beats.get(nodeId) as { statsSource?: string; lastSeenAt?: number } | undefined;
  const res = syncMasterUserUsageInner(nodeId, rows);
  recordOwnershipEvent({
    ts: Date.now(),
    nodeId,
    kind: "master-usage",
    statsSource: liveBeat?.statsSource,
    beatAgeMs: liveBeat?.lastSeenAt ? Date.now() - num(liveBeat.lastSeenAt) : undefined,
    agentOwns: res.skipped === "agent owns node",
    skipped: res.skipped,
    rows: rows.length,
    users: res.users,
    bytes: res.bytes,
  });
  return res;
}

function syncMasterUserUsageInner(
  nodeId: string,
  rows: Array<{ accountId?: string; username?: string; protocol?: string; usedBytes?: number }>,
): { users: number; bytes: number; skipped?: string } {
  // HARD GUARD: this snapshot comes from the panel's LEGACY per-account
  // counters. On a box that also runs the node agent, those rows are stale (or
  // zero for Xray) while the agent reports the real cumulative stats. Letting
  // them replace the ledger is exactly why every per-user figure froze the
  // moment a user connected: node counters kept climbing, but the per-user
  // ledger was overwritten with the legacy snapshot each tick, so every gain
  // computed as 0 (leaderboard 0 B, protocol detail 0 B, period cards 0 B).
  const live = beats.get(nodeId) as { statsSource?: string; lastSeenAt?: number } | undefined;
  const ownsBeat = (b?: { statsSource?: string; lastSeenAt?: number }) =>
    !!b && b.statsSource !== undefined && b.statsSource !== "panel" &&
    Date.now() - num(b.lastSeenAt) < 120_000;
  // The panel VPS is ONE machine that can appear twice in the registry: the
  // `isMaster` control-plane row and the `local-01` agent row the installer
  // registers for the very same box. When that agent is heartbeating it is
  // already measuring this machine's real Xray/SSH counters, so folding the
  // panel's legacy per-account snapshot in as well books the same bytes a
  // second time on top of every agent beat — the "300 MB shows as several GB"
  // report. Stand down whenever either identity is agent-owned.
  const localAgent = beats.get("local-01") as { statsSource?: string; lastSeenAt?: number } | undefined;
  const agentOwns = ownsBeat(live) || (nodeId !== "local-01" && ownsBeat(localAgent));
  if (agentOwns) return { users: 0, bytes: 0, skipped: "agent owns node" };


  const byProto: Record<string, { xray: number; ssh: number; zivpn: number }> = {};

  for (const row of rows) {
    // The ledger is keyed by the canonical account UUID everywhere else; keying
    // this plane by username created a SECOND row per account, which is why the
    // account never accrued and "Top users" read 0 B.
    const user = canonicalAccount(String(row.accountId ?? row.username ?? "").trim()).slice(0, 64);
    if (!user) continue;
    const bytes = Math.max(0, num(row.usedBytes));
    const group = row.protocol === "ssh" ? "ssh" : row.protocol === "zivpn" ? "zivpn" : "xray";
    const split = byProto[user] ?? { xray: 0, ssh: 0, zivpn: 0 };
    split[group] += bytes;
    byProto[user] = split;
  }

  // Never regress a row below what the ledger already holds: the legacy
  // snapshot can lag or briefly report 0 for an account, and replacing a
  // larger measured total with it would erase usage and then re-bill it.
  const existing = userTotalsByProto.get(nodeId) ?? {};
  for (const [user, split] of Object.entries(byProto)) {
    const before = existing[user];
    if (!before) continue;
    split.xray = Math.max(split.xray, Math.max(0, num(before.xray)));
    split.ssh = Math.max(split.ssh, Math.max(0, num(before.ssh)));
    split.zivpn = Math.max(split.zivpn, Math.max(0, num(before.zivpn)));
  }
  // Rows the snapshot does not mention (e.g. an account measured only by the
  // agent) stay exactly as they were instead of disappearing.
  for (const [user, split] of Object.entries(existing)) {
    if (!byProto[user]) {
      byProto[user] = {
        xray: Math.max(0, num(split.xray)),
        ssh: Math.max(0, num(split.ssh)),
        zivpn: Math.max(0, num(split.zivpn)),
      };
    }
  }

  const combined: Record<string, number> = {};
  let bytes = 0;
  for (const [user, split] of Object.entries(byProto)) {
    combined[user] = split.xray + split.ssh + split.zivpn;
    bytes += combined[user];
  }

  // The master runs no agent, so accrueNodeHourly never sees it and its
  // traffic (Xray AND SSH) was missing from every hourly traffic bucket —
  // the dashboard could only show it through the live account ledger, which
  // is why local SSH usage never appeared in the period cards or the graph.
  // Credit the measured increase of this authoritative snapshot instead.
  const prevProto = userTotalsByProto.get(nodeId) ?? {};
  const gains = { xray: 0, ssh: 0, zivpn: 0 };
  // Per-user gains too: without these the per-user minute/hour buckets stay
  // empty for every account served by the master, so the account's Traffic
  // tab and the LAST HOUR / TODAY / THIS WEEK cards read 0 B while the
  // cumulative "Used" figure kept climbing.
  const userGain: Record<string, number> = {};
  /** Same gains, kept per plane so the node's hourly bucket can be written
   *  ONCE (by accrueSeries) with a correct protocol attribution. */
  const userProtoGain: Record<string, { xray: number; ssh: number; zivpn: number }> = {};
  // The SSH plane is owned by the dedicated cumulative channel
  // (POST /api/public/node-ssh-usage) as soon as this node has reported on it
  // once. Folding the SSH part of this snapshot in as well booked every SSH
  // byte a SECOND time into the node's hourly buckets and per-user series —
  // the node card read exactly 2x the real transfer, with the direction split
  // smeared by the node-wide share instead of the measured one.
  const sshOwnedByChannel = sshRawSeen.has(nodeId);
  for (const [user, split] of Object.entries(byProto)) {
    const before = prevProto[user] ?? { xray: 0, ssh: 0, zivpn: 0 };
    const gx = Math.max(0, split.xray - Math.max(0, num(before.xray)));
    const gs = sshOwnedByChannel
      ? 0
      : Math.max(0, split.ssh - Math.max(0, num(before.ssh)));
    const gz = Math.max(0, split.zivpn - Math.max(0, num(before.zivpn)));
    gains.xray += gx;
    gains.ssh += gs;
    gains.zivpn += gz;
    if (gx + gs + gz > 0) userGain[user] = gx + gs + gz;
    if (gx + gs + gz > 0) userProtoGain[user] = { xray: gx, ssh: gs, zivpn: gz };
  }

  // Only accrue once a baseline exists, otherwise the first snapshot after a
  // panel restart would be billed again as fresh traffic.
  //
  // DIRECTION: the master's source (accounts.local_used_bytes) is a TOTAL with
  // no per-direction counter. It is therefore credited undirected — the
  // previous behaviour split it by the panel VPS interface ratio (`txShare`),
  // i.e. it shaped VPN download/upload out of OS, panel and backup traffic.
  // accrueSeries records undirected bytes as unattributed rather than
  // inventing a split; the cumulative ledger below stays authoritative.
  if (Object.keys(prevProto).length && Object.keys(userGain).length) {
    // ONE write per measured byte. accrueSeries already books these exact
    // bytes into this node's hourly bucket (with the per-plane split passed
    // below), so calling accrueProtoHourly as well booked every master-node
    // byte a SECOND time — that is why the local node's period cards read
    // exactly 2x the account's own "Data used" figure for the same traffic.
    accrueSeries(userGain, {}, {}, nodeId, userProtoGain);
  }


  userTotalsByProto.set(nodeId, byProto);
  userTotals.set(nodeId, combined);
  persist.saveUserTotalsByProto(nodeId, byProto);
  persist.saveUserTotals(nodeId, combined);
  rev.v += 1;
  return { users: Object.keys(byProto).length, bytes };
}
