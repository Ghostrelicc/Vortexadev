import { projectHeartbeatUsage } from "@/lib/db/registry-project.server";
import { canonicalAccount } from "@/lib/heartbeat/account-identity.server";
import { nodeHourly, nodeLastCounters, retiredHourly, sshRawSeen, userDaily, userSeries } from "@/lib/heartbeat/state.server";
import type { Beat, CounterSnap, NodeHourlyBucket, UserSeries } from "@/lib/heartbeat/types";
import { HOUR, KEEP_DAYS, KEEP_HOURS, KEEP_MINUTES, MINUTE, num } from "@/lib/heartbeat/util.server";
import { persist } from "@/lib/panel-store.server";

export function bump(series: UserSeries, at: number, down: number, up: number) {
  const mKey = Math.floor(at / MINUTE) * MINUTE;
  const hKey = Math.floor(at / HOUR) * HOUR;
  const newMinute = series.m[mKey] === undefined;
  const newHour = series.h[hKey] === undefined;
  const m = series.m[mKey] ?? [0, 0];
  series.m[mKey] = [m[0] + down, m[1] + up];
  const h = series.h[hKey] ?? [0, 0];
  series.h[hKey] = [h[0] + down, h[1] + up];
  // Prune so memory stays bounded no matter how long the panel runs — but only
  // when a bucket rolls over. Scanning every key on every credited delta was
  // O(users x buckets) per heartbeat, which is what made a long-lived panel
  // steadily heavier than a freshly started one.
  if (newMinute) {
    const mCut = at - KEEP_MINUTES * MINUTE;
    for (const k of Object.keys(series.m)) if (Number(k) < mCut) delete series.m[Number(k)];
  }
  if (newHour) {
    const hCut = at - KEEP_HOURS * HOUR;
    for (const k of Object.keys(series.h)) if (Number(k) < hCut) delete series.h[Number(k)];
  }
}

export function bumpUndirected(series: UserSeries, at: number, bytes: number) {
  const mKey = Math.floor(at / MINUTE) * MINUTE;
  const hKey = Math.floor(at / HOUR) * HOUR;
  const newMinute = series.m[mKey] === undefined;
  const newHour = series.h[hKey] === undefined;
  const m = series.m[mKey] ?? [0, 0, 0];
  series.m[mKey] = [m[0], m[1], (Number(m[2]) || 0) + bytes];
  const h = series.h[hKey] ?? [0, 0, 0];
  series.h[hKey] = [h[0], h[1], (Number(h[2]) || 0) + bytes];
  if (newMinute) {
    const mCut = at - KEEP_MINUTES * MINUTE;
    for (const k of Object.keys(series.m)) if (Number(k) < mCut) delete series.m[Number(k)];
  }
  if (newHour) {
    const hCut = at - KEEP_HOURS * HOUR;
    for (const k of Object.keys(series.h)) if (Number(k) < hCut) delete series.h[Number(k)];
  }
}

/** node|user -> bytes the node measured WITHOUT a direction.
 *
 *  These are never split. Estimating direction (a 50/50 guess, the account's
 *  historical down:up mix, a NIC-derived txShare) invents numbers the node
 *  never reported, so undirected bytes stay explicitly unattributed and are
 *  only exposed as such. The authoritative cumulative ledger still counts
 *  them — this map only records what the DIRECTIONAL history is missing. */
const unattributed = new Map<string, number>();

/** Bytes credited to the ledger for which the node reported no direction. */
export function readUnattributedDirection(): Record<string, number> {
  return Object.fromEntries(unattributed);
}

function noteUnattributed(nodeId: string | undefined, user: string, bytes: number) {
  if (bytes <= 0) return;
  const key = `${nodeId ?? "-"}|${user}`;
  unattributed.set(key, (unattributed.get(key) ?? 0) + bytes);
  if (unattributed.size > 20_000) unattributed.clear();
}
/** (node|account) -> the last credit we booked, used to drop REPLAYS.
 *  The panel sits behind nginx + Cloudflare: a client timeout on a request that
 *  actually reached the server makes the agent re-post the identical sample, and
 *  the SSH/master bridges can re-emit the same measured gain on a retry. Booking
 *  the byte-identical credit for the same account twice within seconds is never
 *  real traffic — it is the duplicate that made the period cards climb far above
 *  the account's authoritative counter (and creep while the user was offline). */
const lastCredit = new Map<string, { at: number; d: number; u: number }>();
const REPLAY_WINDOW_MS = 10_000;

/** Fold one heartbeat's per-user deltas into the history.
 *
 *  `proto` carries the per-user plane split of the very same measured bytes.
 *  Node buckets MUST record it: the period grid only counts protocol-attributed
 *  bytes, and writing rx/tx with an all-zero split made every node-scoped
 *  window ("Last hour", "Today", "This week") read 0 B while the node clearly
 *  moved traffic. */
export function accrueSeries(
  delta: Record<string, number>,
  down: Record<string, number>,
  up: Record<string, number>,
  nodeId?: string,
  proto: Record<string, { xray?: number; ssh?: number; zivpn?: number }> = {},
) {
  const at = Date.now();
  // The relational usage tables get EXACTLY the credits booked below — same
  // canonical identity, same replay filtering. This used to run here, before
  // the loop, with the RAW heartbeat keys and no replay guard, so the durable
  // ledger accrued a second time under each alias and re-booked retried
  // heartbeats the in-memory ledger correctly dropped.
  const projected: Array<{ username: string; up: number; down: number }> = [];
  // Node hourly buckets are booked from the SAME accepted credits as the
  // account ledger (see the loop below), never from a separate pre-pass over
  // the raw keys. That pre-pass summed every alias a node reported an account
  // under and skipped the replay guard, so a re-emitted bridge/SSH sample or a
  // UUID+username alias pair credited the node's Download/Upload twice while
  // the alias-folded, replay-guarded combined ledger stayed correct — the ~2x
  // node traffic bug.
  const accepted: Array<{ rawUser: string; down: number; up: number }> = [];

  for (const [rawUser, totalRaw] of Object.entries(delta)) {
    // ONE identity per account. A node can report the same account under its
    // UUID while an older ingest path left a username-keyed series behind;
    // keeping both keys meant the same bytes lived in two series and readers
    // could pick the inflated one.
    const user = canonicalAccount(rawUser) || String(rawUser);
    const total = num(totalRaw);
    if (total <= 0) continue;
    // Direction is reported under the key the node used, not the canonical one:
    // reading down[user] after canonicalising silently lost the measured split
    // for alias-reported accounts and pushed them into the unsplit path.
    const d = num(down[rawUser]);
    const u = num(up[rawUser]);
    if (d + u <= 0) {
      // The node reported bytes but no direction for them. Keep them as a
      // third, explicitly undirected bucket value so period cards can show the
      // correct Total without fabricating Download/Upload numbers.
      noteUnattributed(nodeId, user, total);
      const creditKey = `${nodeId ?? "-"}|${user}`;
      const prevCredit = lastCredit.get(creditKey);
      if (prevCredit && at - prevCredit.at < REPLAY_WINDOW_MS && prevCredit.d === total && prevCredit.u === -1) {
        continue;
      }
      lastCredit.set(creditKey, { at, d: total, u: -1 });
      const series = userSeries.get(user) ?? { m: {}, h: {} };
      bumpUndirected(series, at, total);
      userSeries.set(user, series);
      persist.saveUserSeries(user, series);
      if (nodeId) {
        const key = new Date(Math.floor(at / HOUR) * HOUR).toISOString();
        const rows = nodeHourly.get(nodeId) ?? {};
        const bucket = rows[key] ?? {
          t: key, rxBytes: 0, txBytes: 0,
          xrayRxBytes: 0, xrayTxBytes: 0,
          sshRxBytes: 0, sshTxBytes: 0,
          zivpnRxBytes: 0, zivpnTxBytes: 0,
          nicRxBytes: 0, nicTxBytes: 0,
        };
        bucket.undirectedBytes = (Number(bucket.undirectedBytes) || 0) + total;
        rows[key] = bucket;
        nodeHourly.set(nodeId, rows);
        persist.saveNodeHourly(nodeId, key, bucket);
      }
      continue;
    }
    // Replay/duplicate guard — byte-identical credit for the same account on
    // the same node inside the retry window is dropped, not booked again.
    const creditKey = `${nodeId ?? "-"}|${user}`;
    const prevCredit = lastCredit.get(creditKey);
    if (prevCredit && at - prevCredit.at < REPLAY_WINDOW_MS && prevCredit.d === d && prevCredit.u === u) {
      continue;
    }
    lastCredit.set(creditKey, { at, d, u });
    if (lastCredit.size > 20_000) {
      for (const [k, v] of lastCredit) if (at - v.at > REPLAY_WINDOW_MS) lastCredit.delete(k);
    }
    projected.push({ username: user, up: u, down: d });
    accepted.push({ rawUser: String(rawUser), down: d, up: u });
    const series = userSeries.get(user) ?? { m: {}, h: {} };
    bump(series, at, d, u);
    userSeries.set(user, series);
    persist.saveUserSeries(user, series);

    // Durable daily log: survives restarts, migrations and DB restores. Kept to
    // a rolling KEEP_DAYS window so the ledger can't grow without bound over
    // years of uptime (the readUserDaily() copy is on the dashboard hot path).
    const day = new Date(at).toISOString().slice(0, 10);
    const days = userDaily.get(user) ?? {};
    const isNewDay = days[day] === undefined;
    const prev = days[day] ?? { down: 0, up: 0 };
    const next = { down: prev.down + d, up: prev.up + u };
    days[day] = next;
    if (isNewDay) {
      const cut = new Date(at - KEEP_DAYS * 24 * HOUR).toISOString().slice(0, 10);
      for (const k of Object.keys(days)) if (k < cut) delete days[k];
    }
    userDaily.set(user, days);
    persist.saveUserDaily(user, day, next);
  }

  if (nodeId && accepted.length) {
    const measuredDown = accepted.reduce((sum, c) => sum + c.down, 0);
    const measuredUp = accepted.reduce((sum, c) => sum + c.up, 0);
    if (measuredDown + measuredUp > 0) {
      const key = new Date(Math.floor(at / HOUR) * HOUR).toISOString();
      const rows = nodeHourly.get(nodeId) ?? {};
      const bucket = rows[key] ?? {
        t: key, rxBytes: 0, txBytes: 0,
        xrayRxBytes: 0, xrayTxBytes: 0,
        sshRxBytes: 0, sshTxBytes: 0,
        zivpnRxBytes: 0, zivpnTxBytes: 0,
        nicRxBytes: 0, nicTxBytes: 0,
      };
      bucket.rxBytes += measuredUp;
      bucket.txBytes += measuredDown;
      // Per-plane attribution of exactly the same bytes — never extra ones.
      // Each user's measured up/down is distributed over the planes the node
      // reported for that user; with no split reported the bytes go to Xray,
      // the only plane older agents metered.
      for (const credit of accepted) {
        const d = credit.down;
        const u = credit.up;
        const split = proto[credit.rawUser];
        const x = Math.max(0, num(split?.xray));
        const s = Math.max(0, num(split?.ssh));
        const z = Math.max(0, num(split?.zivpn));
        const sum = x + s + z;
        if (sum <= 0) {
          bucket.xrayRxBytes += u;
          bucket.xrayTxBytes += d;
          continue;
        }
        // Give the remainder to the largest plane so rounding can neither
        // create nor lose a byte against rx/tx.
        const parts = [
          { rx: Math.round((u * x) / sum), tx: Math.round((d * x) / sum), plane: "xray" as const, w: x },
          { rx: Math.round((u * s) / sum), tx: Math.round((d * s) / sum), plane: "ssh" as const, w: s },
          { rx: Math.round((u * z) / sum), tx: Math.round((d * z) / sum), plane: "zivpn" as const, w: z },
        ];
        const biggest = parts.reduce((a, b) => (b.w > a.w ? b : a));
        biggest.rx += u - parts.reduce((t, p) => t + p.rx, 0);
        biggest.tx += d - parts.reduce((t, p) => t + p.tx, 0);
        for (const part of parts) {
          if (part.plane === "xray") { bucket.xrayRxBytes += Math.max(0, part.rx); bucket.xrayTxBytes += Math.max(0, part.tx); }
          else if (part.plane === "ssh") { bucket.sshRxBytes += Math.max(0, part.rx); bucket.sshTxBytes += Math.max(0, part.tx); }
          else { bucket.zivpnRxBytes += Math.max(0, part.rx); bucket.zivpnTxBytes += Math.max(0, part.tx); }
        }
      }
      rows[key] = bucket;
      nodeHourly.set(nodeId, rows);
      persist.saveNodeHourly(nodeId, key, bucket);
    }
  }
  // One durable write per accepted credit, canonical identity, replays already
  // dropped — the relational ledger and the in-memory one can no longer drift.
  if (nodeId && projected.length) projectHeartbeatUsage(nodeId, projected, at);
  if (userSeries.size > 2000) {
    // Hard cap: drop the users with no recent activity first.
    const rows = [...userSeries.entries()]
      .map(([k, v]) => {
        const last = Math.max(0, ...Object.keys(v.m).map(Number), ...Object.keys(v.h).map(Number));
        return [k, last] as const;
      })
      .sort((a, b) => a[1] - b[1]);
    for (const [k] of rows.slice(0, userSeries.size - 2000)) userSeries.delete(k);
  }
}

/** Per-user daily traffic log (`YYYY-MM-DD` -> [down, up]) straight from the
 *  durable store, so a restored backup shows the same history. */
export function readUserDaily(): Record<string, Record<string, { down: number; up: number }>> {
  const out: Record<string, Record<string, { down: number; up: number }>> = {};
  for (const [u, days] of userDaily) out[u] = { ...days };
  return out;
}

export function readUserSeries(): Record<string, UserSeries> {
  const out: Record<string, UserSeries> = {};
  for (const [k, v] of userSeries) out[k] = { m: { ...v.m }, h: { ...v.h } };
  return out;
}

/** Hourly buckets belonging to nodes that were deleted. Rendered on the shared
 *  history graph so a delete never drops that history from the fleet view for
 *  admins on other browsers/devices. */
export function readRetiredHourly(): NodeHourlyBucket[] {
  return Array.from(retiredHourly.values()).sort((a, b) => a.t.localeCompare(b.t));
}

/** Fold one accepted heartbeat's cumulative counters into the per-node hourly
 *  ledger. This is the SINGLE authoritative source of the fleet's traffic
 *  history — every browser bucket-store is a derived cache of what we do here.
 *
 *  Correctness rules:
 *   • First-ever beat from a node establishes the baseline and credits nothing.
 *   • Counter regressions (agent restart, xray-stats.db wipe, socket-fallback
 *     rollover) are treated as a reset: baseline moves, no bytes credited.
 *   • A physically impossible delta (>125 GiB/s over the elapsed window) is
 *     dropped as garbage; baseline still moves forward.
 *   • Idle beacons (no rxBytes/txBytes fields at all) are ignored — merging
 *     into an hourly bucket requires actual counter values to diff against.
 *
 *  Legacy agents that don't split per-protocol counters still credit the
 *  combined rxBytes/txBytes bucket; the per-protocol totals stay 0 for them,
 *  matching the "unknown split" reality on the wire. */
/* accrueSshHourly() and accrueProtoHourly() lived here. Both were extra write
 * paths into the same hourly buckets that accrueSeries() already fills from
 * the cumulative per-user ledger, so any caller double-counted the bytes, and
 * accrueProtoHourly additionally split totals by a caller-supplied direction
 * share. Deleted rather than deprecated so they cannot be wired up again. */

export function accrueNodeHourly(nodeId: string, body: Beat) {
  // Modern agents provide attributable per-user counters. Those are accrued by
  // accrueSeries above and are the source of truth; do not also book the node's
  // transport VPN counters, which would count the same bytes a second time.
  //
  // The physical NIC counters are a DIFFERENT metric (everything the box moved
  // on its uplink, not per-user payload), so they are still accrued here — the
  // browser used to be the only thing computing them, which is exactly why NIC
  // history depended on a tab being open.
  const nicOnly =
    (body.userTotalsByProto && Object.keys(body.userTotalsByProto).length > 0) ||
    (body.userDelta && Object.keys(body.userDelta).length > 0);
  if (
    body.rxBytes === undefined &&
    body.txBytes === undefined &&
    body.vpsRxBytes === undefined &&
    body.vpsTxBytes === undefined
  )
    return;
  const at = Date.now();
  const cur: CounterSnap = {
    rx: num(body.rxBytes),
    tx: num(body.txBytes),
    xrayRx: num(body.xrayRxBytes),
    xrayTx: num(body.xrayTxBytes),
    sshRx: num(body.sshRxBytes),
    sshTx: num(body.sshTxBytes),
    zivpnRx: num(body.zivpnRxBytes),
    zivpnTx: num(body.zivpnTxBytes),
    vpsRx: num(body.vpsRxBytes),
    vpsTx: num(body.vpsTxBytes),
    at,
  };
  const prev = nodeLastCounters.get(nodeId);
  nodeLastCounters.set(nodeId, cur);
  persist.saveLastCounters(nodeId, cur);
  if (!prev) return;

  // Reset guard: any cumulative counter regressed => treat this beat as the
  // new baseline for that specific counter (delta = 0).
  //
  // A ZERO/absent previous value is also "no baseline", not "the node moved its
  // whole lifetime in this interval". An agent that reports a counter only from
  // its second beat onwards (older builds, a NIC counter that appears once the
  // interface is detected) made the panel book the VPS's ENTIRE lifetime NIC
  // total into the current hour — a box with 9 GiB of prior wire traffic read
  // as 9 GiB "used" right after being added, while the customer had moved tens
  // of megabytes. Nothing is credited until two consecutive non-zero reads.
  //
  // A long GAP is the same class of error: a node that was offline (or a panel
  // that just restored persisted counters) would dump hours or days of wire
  // traffic into whatever hour it came back in. Re-baseline instead.
  const stale = cur.at - prev.at > 10 * MINUTE;
  const d = (a: number, b: number) => (b > 0 && a >= b && !stale ? a - b : 0);
  let drx = d(cur.rx, prev.rx);
  let dtx = d(cur.tx, prev.tx);
  const dxr = d(cur.xrayRx, prev.xrayRx);
  const dxt = d(cur.xrayTx, prev.xrayTx);
  let dsr = d(cur.sshRx, prev.sshRx);
  let dst = d(cur.sshTx, prev.sshTx);
  const dzr = d(cur.zivpnRx, prev.zivpnRx);
  const dzt = d(cur.zivpnTx, prev.zivpnTx);
  // Wire (NIC) deltas — the number the host bills against. Accrued alongside
  // VPN bytes so a freshly added node shows real NIC usage on the very first
  // hour, without needing a browser tab open to compute deltas client-side.
  const dnr = d(num(cur.vpsRx), num(prev.vpsRx));
  const dnt = d(num(cur.vpsTx), num(prev.vpsTx));

  // SSH is owned by the dedicated cumulative channel
  // (POST /api/public/node-ssh-usage). Agents older than the split — and the
  // heartbeat's own SSH fold — also carry those same bytes inside
  // rxBytes/txBytes/sshRxBytes/sshTxBytes, so crediting both planes billed
  // every SSH byte twice (the "70 MB used, panel says 116 MB" report).
  // Whenever this node has ever reported on the SSH channel, its heartbeat
  // SSH contribution is discarded here — exactly once, in one place.
  if (sshRawSeen.has(nodeId)) {
    drx = Math.max(0, drx - dsr);
    dtx = Math.max(0, dtx - dst);
    dsr = 0;
    dst = 0;
  }

  // Sanity ceiling — 125 GiB/s is a 1 Tbps link, well above anything real.
  const elapsedSec = Math.max(1, (cur.at - prev.at) / 1000);
  const ceiling = elapsedSec * 125 * 1024 ** 3;
  if (drx > ceiling || dtx > ceiling) return;

  const hourStart = Math.floor(cur.at / HOUR) * HOUR;
  const key = new Date(hourStart).toISOString();
  const rows = nodeHourly.get(nodeId) ?? {};
  const isNewHour = rows[key] === undefined;
  const b: NodeHourlyBucket = rows[key] ?? {
    t: key,
    rxBytes: 0,
    txBytes: 0,
    xrayRxBytes: 0,
    xrayTxBytes: 0,
    sshRxBytes: 0,
    sshTxBytes: 0,
    zivpnRxBytes: 0,
    zivpnTxBytes: 0,
    nicRxBytes: 0,
    nicTxBytes: 0,
  };
  if (!nicOnly) {
    b.rxBytes += drx;
    b.txBytes += dtx;
    b.xrayRxBytes += dxr;
    b.xrayTxBytes += dxt;
    b.sshRxBytes += dsr;
    b.sshTxBytes += dst;
    b.zivpnRxBytes += dzr;
    b.zivpnTxBytes += dzt;
  }
  if (dnr <= ceiling && dnt <= ceiling) {
    b.nicRxBytes = (b.nicRxBytes ?? 0) + dnr;
    b.nicTxBytes = (b.nicTxBytes ?? 0) + dnt;
  }
  rows[key] = b;
  persist.saveNodeHourly(nodeId, key, b);

  // Prune to KEEP_HOURS so a long-running process never accumulates unbounded
  // rows. Only worth doing when the hour actually rolled over — every beat in
  // between lands in the same bucket and has nothing to expire.
  if (isNewHour) {
    const cutoff = cur.at - KEEP_HOURS * HOUR;
    for (const k of Object.keys(rows)) {
      if (new Date(k).getTime() < cutoff) delete rows[k];
    }
    pruneRetiredHourly(cutoff);
  }
  nodeHourly.set(nodeId, rows);
}

/** Retired-node buckets are merged in on delete and were never expired, so a
 *  panel that ran for years kept every hour of every node it ever removed in
 *  RAM (and in every history response). Same window as the live buckets. */
export function pruneRetiredHourly(cutoff: number) {
  for (const k of retiredHourly.keys()) {
    if (new Date(k).getTime() < cutoff) retiredHourly.delete(k);
  }
}

export function* iterateNodeHourly(nodeId?: string | null): IterableIterator<NodeHourlyBucket> {
  if (nodeId) {
    for (const bucket of Object.values(nodeHourly.get(nodeId) ?? {})) yield bucket;
    return;
  }
  for (const rows of nodeHourly.values()) {
    for (const key in rows) yield rows[key];
  }
  yield* retiredHourly.values();
}

/** nodeId -> sorted hourly buckets (oldest first). Cheap: everything is in RAM. */
export function readNodeHourly(): Record<string, NodeHourlyBucket[]> {
  const out: Record<string, NodeHourlyBucket[]> = {};
  for (const [nodeId, rows] of nodeHourly) {
    out[nodeId] = Object.values(rows).sort(
      (a, b) => new Date(a.t).getTime() - new Date(b.t).getTime(),
    );
  }
  return out;
}

/** DEPRECATED — intentionally a no-op. Do not resurrect.
 *
 *  Self-reported, non-idempotent per-user deltas (agent WS / RPC push) are the
 *  same bytes the signed heartbeat later reports as cumulative totals. The
 *  cumulative path is the single authoritative ledger: it diffs against its own
 *  watermark, so retries and reconnects add zero bytes. Accruing deltas here as
 *  well double-billed every byte and let usage grow after a user went offline. */
export function ingestNodeDelta(
  _nodeId: string,
  _delta: Record<string, number>,
  _down: Record<string, number>,
  _up: Record<string, number>,
) {
  /* no-op: see accrueSeries() driven by cumulative heartbeat totals */
}
