import { canonicalizeBeat } from "@/lib/heartbeat/account-identity.server";
import { finalizeBeat } from "@/lib/heartbeat/beat-finalize.server";
import { ONLINE_STALE_MS } from "@/lib/heartbeat/feed-snapshot.server";
import { mergeSessions } from "@/lib/heartbeat/ip-enforcement.server";
import { recordOwnershipEvent } from "@/lib/heartbeat/ownership-log.server";
import { beats, nodeEvents, nodeHourly, nodeLastCounters, userSets, userTotals, userTotalsByProto } from "@/lib/heartbeat/state.server";
import type { Beat, NodeServiceState, NodeSession } from "@/lib/heartbeat/types";
import { accrueSeries } from "@/lib/heartbeat/usage-hourly.server";
import { mergeSelfBench, sanitizeSelfBench } from "@/lib/heartbeat/self-bench";
import { applyCumulativeUserTotals, deleteSshRawBaseline } from "@/lib/heartbeat/usage-ledger.server";
import { EVENTS_CAP, cleanHost, num, saneRate } from "@/lib/heartbeat/util.server";
import { kvGet, kvPut, persist } from "@/lib/panel-store.server";
import { deleteNodePin, setNodePin } from "@/routes/api/public/node-handshake";

export async function processBeat(body: Beat): Promise<Record<string, unknown>> {
if (!body.nodeId) return { ok: false, error: "missing nodeId" };
// Normalise per-user keys (account UUID) and resolve display names before any
// accrual/presence code runs.
canonicalizeBeat(body);
const incomingUuid =
  typeof body.nodeUuid === "string" && body.nodeUuid.trim() ? body.nodeUuid.trim() : "";
const priorEntry = beats.get(body.nodeId);
const priorUuid = priorEntry?.nodeUuid ?? "";
if (incomingUuid && priorUuid && incomingUuid !== priorUuid) {
  userTotals.delete(body.nodeId);
  userTotalsByProto.delete(body.nodeId);
  deleteSshRawBaseline(body.nodeId);
  // Keep the node's desired user set: an identity echo must never erase
  // the accounts assigned to it (it caused account loss on restart).
  nodeLastCounters.delete(body.nodeId);
  nodeHourly.delete(body.nodeId);
  deleteNodePin(body.nodeId);
  beats.delete(body.nodeId);
  try {
    persist.deleteNode(body.nodeId);
  } catch {
    /* best effort */
  }
}

// Beats carry the agent's cert fingerprint: keep the RPC pin table warm
// so panel → node pushes never fail with "node not paired".
if (body.fingerprint) {
  setNodePin(body.nodeId, body.fingerprint, body.agentPort, body.version, body.nodeUuid);
}
// Deep-idle beacons only carry {nodeId, idle:true}. Merge onto the last
// full snapshot so cumulative byte counters (and CPU/RAM/disk) are never
// reset to 0 — that was zeroing every usage card on the dashboard.
const prev = beats.get(body.nodeId);
const keep = (v: number | undefined, old: number | undefined) =>
  v === undefined || v === null ? num(old) : num(v);
// Online users come straight from the node's own measurement. An idle
// beacon carries no list, so keep the previous one only while it is
// fresh (<2 min) — after that the node is idle and nobody is online.
const reportsOnline = Array.isArray(body.onlineUsers);
const prevFresh = prev ? Date.now() - prev.onlineAt < ONLINE_STALE_MS : false;
const onlineUsers = reportsOnline
  ? (body.onlineUsers ?? []).map(String).filter(Boolean)
  : prevFresh
    ? prev!.onlineUsers
    : [];
let userDelta = reportsOnline
  ? Object.fromEntries(
      Object.entries(body.userDelta ?? {}).map(([k, v]) => [String(k), num(v)]),
    )
  : prevFresh
    ? prev!.userDelta
    : {};
// NOTE — no synthetic attribution.
// Node-level counter movement (NIC / socket residual) is NOT VPN usage: it
// also contains OS updates, agent traffic and probes, and spreading it over
// "who looks online" invented usage the node never measured per user (a
// freshly started node instantly showed multi-GB "VPN traffic"). Only the
// per-user numbers a node actually measured (`userDelta`,
// `userDeltaByProto`, `userTotalsByProto`) are ever credited.
// With real per-user stats the session count IS the online-user count.
const vpnSessions = reportsOnline
  ? onlineUsers.length
  : Math.floor(num(body.vpnSessions, prev?.vpnSessions ?? 0));
const explicitVpnCounters =
  body.vpnSessions !== undefined &&
  (body.rxBytes !== undefined || body.txBytes !== undefined);
beats.set(body.nodeId, {
  lastSeenAt: Date.now(),
  nodeUuid: incomingUuid || priorUuid,

  cpu: keep(body.cpu, prev?.cpu),
  ram: keep(body.ram, prev?.ram),
  disk: keep(body.disk, prev?.disk),
  // Live rates legitimately drop to 0 when idle. Absurd Tbps/Gbps
  // spikes are counter-reset noise and must never reach the UI.
  nicIn: vpnSessions > 0 || body.vpnSessions === undefined ? saneRate(body.nicIn) : 0,
  nicOut: vpnSessions > 0 || body.vpnSessions === undefined ? saneRate(body.nicOut) : 0,
  // New agents send VPN-only counters. Trust those explicit values even
  // when lower than old physical-NIC totals, so stale fake usage clears.
  // Legacy/idle beats keep old counters moving forward.
  rxBytes: explicitVpnCounters
    ? num(body.rxBytes, prev?.rxBytes ?? 0)
    : Math.max(keep(body.rxBytes, prev?.rxBytes), num(prev?.rxBytes)),
  txBytes: explicitVpnCounters
    ? num(body.txBytes, prev?.txBytes ?? 0)
    : Math.max(keep(body.txBytes, prev?.txBytes), num(prev?.txBytes)),
  vpnSessions,
  agentPort: keep(body.agentPort, prev?.agentPort),
  version: String(body.version ?? prev?.version ?? "node-1"),
  onlineUsers,
  userDelta,
  statsSource: String(body.statsSource ?? prev?.statsSource ?? "sockets"),
  sessions: mergeSessions(
    Array.isArray(body.sessions) ? (body.sessions as NodeSession[]) : undefined,
    onlineUsers,
    body.userIps as Record<string, string[]> | undefined,
    prevFresh ? (prev?.sessions ?? []) : [],
  ),

  vpsRxBytes: Math.max(keep(body.vpsRxBytes, prev?.vpsRxBytes), num(prev?.vpsRxBytes)),
  vpsTxBytes: Math.max(keep(body.vpsTxBytes, prev?.vpsTxBytes), num(prev?.vpsTxBytes)),
  vpsNicIn: saneRate(body.vpsNicIn ?? prev?.vpsNicIn),
  vpsNicOut: saneRate(body.vpsNicOut ?? prev?.vpsNicOut),
  installed: body.installed === undefined ? (prev?.installed ?? false) : !!body.installed,
  // Missing fields never erase the node's persisted installer choices.
  vpnDomain: cleanHost(body.vpnDomain) || prev?.vpnDomain || "",
  panelDomain: cleanHost(body.panelDomain) || prev?.panelDomain || "",
  services:
    body.services && typeof body.services === "object"
      ? Object.fromEntries(
          Object.entries(body.services)
            .slice(0, 12)
            .map(([k, v]) => [
              String(k),
              {
                installed: !!(v as NodeServiceState)?.installed,
                running: !!(v as NodeServiceState)?.running,
                unit: String((v as NodeServiceState)?.unit ?? ""),
                state: String((v as NodeServiceState)?.state ?? ""),
                uptime: num((v as NodeServiceState)?.uptime),
              },
            ]),
        )
      : (prev?.services ?? {}),
  bench: mergeSelfBench(prev?.bench, sanitizeSelfBench(body.bench)),
  nics:
    Array.isArray(body.nics) && body.nics.length
      ? body.nics.slice(0, 8).map((n) => ({
          name: String(n?.name ?? ""),
          up: !!n?.up,
          speedMbps: num(n?.speedMbps),
          mtu: num(n?.mtu),
          duplex: String(n?.duplex ?? ""),
          ip: String(n?.ip ?? ""),
          rxBytes: num(n?.rxBytes),
          txBytes: num(n?.txBytes),
          rxBps: saneRate(n?.rxBps),
          txBps: saneRate(n?.txBps),
          errIn: num(n?.errIn),
          errOut: num(n?.errOut),
          dropIn: num(n?.dropIn),
          dropOut: num(n?.dropOut),
        }))
      : (prev?.nics ?? []),
  // Journal tails ride on the connect beat, so the panel can render the
  // stack's logs before anyone opens an RPC/SSH session.
  logs:
    body.logs && typeof body.logs === "object"
      ? Object.fromEntries(
          Object.entries(body.logs)
            .slice(0, 10)
            .map(([k, v]) => [String(k).slice(0, 40), String(v ?? "").slice(-8000)]),
        )
      : (prev?.logs ?? {}),
  configStatus: Array.isArray((body as { configStatus?: unknown }).configStatus)
    ? ((body as { configStatus: unknown[] }).configStatus.slice(0, 100) as Record<string, unknown>[]).map((x) => ({
        id: String(x?.id ?? ""),
        rev: num(x?.rev),
        ok: !!x?.ok,
        error: String(x?.error ?? "").slice(0, 400),
      }))
    : (prev?.configStatus ?? []),
  configStatusAt: Array.isArray((body as { configStatus?: unknown }).configStatus) ? Date.now() : num(prev?.configStatusAt),
  logsAt: body.logs && typeof body.logs === "object" ? Date.now() : num(prev?.logsAt),
  fingerprint:
    body.fingerprint && /^[0-9a-f]{64}$/i.test(body.fingerprint)
      ? body.fingerprint.toLowerCase()
      : String(prev?.fingerprint ?? ""),

  cores: num(body.cores) || num(prev?.cores),
  ramTotalBytes: num(body.ramTotalBytes) || num(prev?.ramTotalBytes),
  ramUsedBytes: num(body.ramUsedBytes) || num(prev?.ramUsedBytes),
  diskTotalBytes: num(body.diskTotalBytes) || num(prev?.diskTotalBytes),
  diskUsedBytes: num(body.diskUsedBytes) || num(prev?.diskUsedBytes),
  onlineAt: reportsOnline ? Date.now() : (prev?.onlineAt ?? 0),
});
// Persist the merged snapshot: on a process restart the beat entry we
// just built is reloaded verbatim, so the panel does not fall back to
// "Pending" for every node until each one beats again.
persist.saveBeat(body.nodeId, beats.get(body.nodeId));

// Item #1b diagnostics: record which measurer claims this node on each beat.
recordOwnershipEvent({
  ts: Date.now(),
  nodeId: String(body.nodeId),
  kind: "beat",
  statsSource: beats.get(body.nodeId)?.statsSource,
  beatAgeMs: 0,
});

// Node-local events ride the beat. The node never talks to Telegram —
// the panel stores them for the alert feed and forwards them onward.
if (Array.isArray(body.events)) {
  for (const raw of body.events.slice(0, 40)) {
    const kind = String(raw?.kind ?? "").slice(0, 40);
    if (!kind) continue;
    const ts = num(raw?.ts) || Date.now();
    const evt = {
      id: `${body.nodeId}:${ts}:${kind}:${String(raw?.user ?? raw?.service ?? "")}`,
      nodeId: String(body.nodeId),
      kind,
      ts,
      ...(raw?.user ? { user: String(raw.user).slice(0, 64) } : {}),
      ...(raw?.service ? { service: String(raw.service).slice(0, 40) } : {}),
      ...(raw?.reason ? { reason: String(raw.reason).slice(0, 240) } : {}),
    };
    nodeEvents.push(evt);
    persist.pushEvent(evt);
  }
  if (nodeEvents.length > EVENTS_CAP) nodeEvents.splice(0, nodeEvents.length - EVENTS_CAP);
}


// Accrue the per-user deltas this node just measured into a cumulative
// per-node/per-user ledger. A cumulative snapshot is independently
// idempotent, so it must also feed history even if a legacy/deep-idle
// beat omitted onlineUsers; otherwise the all-time ledger advances but
// month/day buckets stay behind.
const cumulative = applyCumulativeUserTotals(body.nodeId, body.userTotalsByProto, body.userTotalsDirectional);
const cumulativeApplied = cumulative !== null;
// No salvage / estimation path: when a node cannot say who used the bytes,
// the panel records nothing for accounts and raises a visible event instead
// of distributing node counter growth across "probably online" users.
reportUnattributed(body, userDelta, cumulativeApplied);
if (reportsOnline || cumulativeApplied) {
  if (!cumulativeApplied) {
    // PRESENCE-ONLY BEAT — deliberately credits nothing.
    //
    // Without a cumulative snapshot the only figure on offer is the beat's
    // self-reported `userDelta`, and that number is NOT idempotent: the panel
    // sits behind nginx + Cloudflare, so a client timeout that actually reached
    // the server re-sends the identical delta and the old `ledger[user] += d`
    // billed it a second time. That is the same class of bug that turned ~90 MB
    // of real traffic into ~210 MB on the usage cards, which is why the
    // cumulative path diffs against a stored baseline instead.
    //
    // So: update presence/status (handled below and by finalizeBeat), skip
    // accrual entirely, and make the situation visible instead of silently
    // drifting — a node landing here repeatedly needs its agent updated.
    const key = `heartbeat.deltaOnlyBeats.v1.${body.nodeId}`;
    const prev = (kvGet(key) ?? {}) as { count?: number; bytesSkipped?: number };
    const skipped = Object.values(userDelta).reduce((sum, v) => sum + Math.max(0, num(v)), 0);
    if (skipped > 0) {
      kvPut(key, {
        at: Date.now(),
        count: num(prev.count) + 1,
        bytesSkipped: num(prev.bytesSkipped) + skipped,
        detail: "node needs update — usage from this node is self-reported deltas only and is not billed",
      });
      nodeEvents.push({
        id: `${body.nodeId}:delta-only:${Math.floor(Date.now() / 60_000)}`,
        nodeId: String(body.nodeId),
        kind: "usage.delta_only",
        ts: Date.now(),
        reason: "node needs update — beat carried no cumulative user totals, usage not credited",
      });
      if (nodeEvents.length > EVENTS_CAP) nodeEvents.splice(0, nodeEvents.length - EVENTS_CAP);
    }
  }
  // …and into the per-user time series, so "today / this week / this
  // month" reflect what the nodes measured, not just panel-proxied
  // traffic (which is always 0 for accounts living on a remote node).
  //
  // The beat's self-reported userDeltaDown/userDeltaUp are deliberately NOT
  // read here: they are replayable and only carry a ratio, so the only
  // directional input is the cumulative per-direction snapshot diffed
  // upstream in applyCumulativeUserTotals().
  //
  // When the node ships cumulative totals, the ledger diff is the only
  // trustworthy delta — `userDelta` is re-sent verbatim on a retried
  // beat and would be credited twice.
  // Only a cumulative snapshot is billable (see the presence-only branch
  // above): with no snapshot there is nothing idempotent to diff, so the
  // series and the journal get an empty delta rather than a replayable one.
  let seriesDelta: Record<string, number> = {};
  let seriesDown: Record<string, number> = {};
  let seriesUp: Record<string, number> = {};
  if (cumulative) {
    seriesDelta = cumulative.gained;
    seriesDown = {};
    seriesUp = {};
    // Each direction is diffed against ITS OWN cumulative watermark upstream
    // (applyCumulativeUserTotals). Re-splitting the combined ledger gain by
    // the current down:up ratio is what pushed a stalled upload's share onto
    // download the moment a session dropped, so the measured per-direction
    // gains are used verbatim whenever the node sent a directional snapshot.
    // Only a user with no directional snapshot falls back to apportioning.
    for (const [user, total] of Object.entries(seriesDelta)) {
      const measuredDown = num(cumulative.gainedDown[user]);
      const measuredUp = num(cumulative.gainedUp[user]);
      if (measuredDown + measuredUp > 0) {
        seriesDown[user] = measuredDown;
        seriesUp[user] = measuredUp;
        continue;
      }
      // No cumulative directional snapshot for this user. The beat's own
      // userDeltaDown/Up is a self-reported, replayable ratio — rescaling the
      // idempotent total by it invents a direction the node never measured
      // cumulatively. Leave it undirected; accrueSeries records the bytes as
      // unattributed instead of guessing.
      seriesDown[user] = 0;
      seriesUp[user] = 0;
    }
  }
  accrueSeries(seriesDelta, seriesDown, seriesUp, body.nodeId);

  // Durable, append-only journal of everything this beat credited.
  // Totals live in memory and are checkpointed; the journal is what
  // makes a panel move / DB migration lossless — every measured byte
  // stays attributable to (node, account, minute) forever.
  const beatTs = Date.now();
  const rawProtoDelta =
    body.userDeltaByProto && typeof body.userDeltaByProto === "object"
      ? (body.userDeltaByProto as Record<
          string,
          { xray?: number; ssh?: number; zivpn?: number }
        >)
      : {};
  // Same rule as above: on a cumulative beat only the ledger gain is
  // real, so the per-protocol split is rescaled onto it instead of
  // being journalled at its self-reported (replayable) magnitude.
  const protoDelta: Record<string, { xray?: number; ssh?: number; zivpn?: number }> = {};
  if (cumulative) {
    for (const [user, total] of Object.entries(seriesDelta)) {
      const split = rawProtoDelta[user];
      if (!split) continue;
      const sum = Math.max(0, num(split.xray)) + Math.max(0, num(split.ssh)) + Math.max(0, num(split.zivpn));
      if (sum <= 0) continue;
      const f = num(total) / sum;
      protoDelta[user] = {
        xray: Math.round(Math.max(0, num(split.xray)) * f),
        ssh: Math.round(Math.max(0, num(split.ssh)) * f),
        zivpn: Math.round(Math.max(0, num(split.zivpn)) * f),
      };
    }
  }
  const journalUsers = new Set([
    ...Object.keys(seriesDelta ?? {}),
    ...Object.keys(protoDelta),
  ]);
  for (const rawUser of journalUsers) {
    const user = String(rawUser);
    const split = protoDelta[user] ?? {};
    const total = num((seriesDelta as Record<string, unknown>)?.[user]);
    const down = num(seriesDown[user]);
    const up = num(seriesUp[user]);
    const xray = Math.max(0, num(split.xray));
    const ssh = Math.max(0, num(split.ssh));
    const zivpn = Math.max(0, num(split.zivpn));
    if (total <= 0 && down <= 0 && up <= 0 && xray <= 0 && ssh <= 0 && zivpn <= 0) continue;
    persist.appendUsageEvent({
      // Deterministic id ⇒ a replayed beat is ignored, not re-billed.
      id: `${body.nodeId}:${user}:${beatTs}`,
      ts: beatTs,
      nodeId: String(body.nodeId),
      user,
      // Only the MEASURED download is journalled. Treating "total minus the
      // reported upload" as download turned a lagging upload counter into
      // phantom download bytes for users who had just disconnected.
      down,
      up,
      xray,
      ssh,
      zivpn,
    });
  }
}

  return finalizeBeat(body as Beat & { nodeId: string });
}

// ─────────────────────────────────────────────────────────────────────────
// Visibility instead of estimation.
//
// When a node's counters grow but its per-user stats channel returns nothing,
// the panel records NO account usage — it raises a `usage.unattributed`
// event so the real problem (Xray stats API down, tag mismatch) is fixed at
// the source. Distributing those bytes over guessed users is exactly the
// fake data the dashboard must never show.

/** nodeId -> consecutive beats seen with counter growth and no per-user data. */
const blindGrowth = new Map<string, number>();
const BLIND_ALERT_AFTER = 4;

function reportUnattributed(
  body: Beat,
  userDelta: Record<string, number>,
  cumulativeApplied: boolean,
): void {
  const nodeId = String(body.nodeId ?? "");
  if (!nodeId || cumulativeApplied) return;
  const measured = Object.values(userDelta).reduce((s, v) => s + Math.max(0, num(v)), 0);
  if (measured > 0) {
    blindGrowth.delete(nodeId);
    return;
  }
  if (body.rxBytes === undefined && body.txBytes === undefined) return;

  const prevCounter = nodeLastCounters.get(nodeId);
  if (!prevCounter) return;
  const curTotal = num(body.rxBytes) + num(body.txBytes);
  const prevTotal = num(prevCounter.rx) + num(prevCounter.tx);
  const growth = curTotal > prevTotal ? curTotal - prevTotal : 0;
  if (growth < 1024) {
    blindGrowth.delete(nodeId);
    return;
  }

  const strikes = (blindGrowth.get(nodeId) ?? 0) + 1;
  blindGrowth.set(nodeId, strikes);
  if (strikes !== BLIND_ALERT_AFTER) return;
  const evt = {
    id: `${nodeId}:${Date.now()}:usage.unattributed`,
    nodeId,
    kind: "usage.unattributed",
    ts: Date.now(),
    reason:
      "node counters moved but the node reported no per-user usage — nothing was credited to any account",
  };
  nodeEvents.push(evt);
  try {
    persist.pushEvent(evt);
  } catch {
    /* best effort */
  }
  if (nodeEvents.length > EVENTS_CAP) nodeEvents.splice(0, nodeEvents.length - EVENTS_CAP);
}
