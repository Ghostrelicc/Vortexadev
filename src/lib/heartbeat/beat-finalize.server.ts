import { realityAckFor } from "@/lib/reality-keys.server";
import { buildBannerBundle, getBannerRev } from "@/lib/banner-store";
import { broadcastWS } from "@/lib/heartbeat/feed-snapshot.server";
import { fleetBlocks, ipBansFor, recordUserIps } from "@/lib/heartbeat/ip-enforcement.server";
import { rev } from "@/lib/heartbeat/state.server";
import { confirmAppliedFromHeartbeat } from "@/lib/node-applied-store.server";
import { ipStrikePolicy } from "@/lib/ip-strike-policy.server";
import { banSafeIps } from "@/lib/admin-ip-guard";
import type { Beat } from "@/lib/heartbeat/types";
import { accrueNodeHourly } from "@/lib/heartbeat/usage-hourly.server";
import { readNodeUserSet } from "@/lib/heartbeat/user-sets.server";
import { benchRequestFor } from "@/lib/heartbeat/bench-request.server";
import { getNodePin } from "@/routes/api/public/node-handshake";
import { userSets } from "@/lib/heartbeat/state.server";
import { getNodeSecret } from "@/lib/panel-security";
import { usersFragment } from "@/lib/node-seal.server";

/** Main heartbeats include both SSH and Xray devices; UUIDs select the plane. */
export function recordHeartbeatIps(body: Beat & { nodeId: string }): void {
  if (!body.userIps || typeof body.userIps !== "object") return;
  const sshIds = new Set<string>();
  for (const set of userSets.values()) {
    for (const user of set.users.ssh ?? []) {
      const row = user as Record<string, unknown>;
      const id = String(row.accountId ?? "");
      if (id) sshIds.add(id);
    }
  }
  for (const session of body.sessions ?? []) {
    if (session.service === "ssh" || session.protocol === "ssh") {
      sshIds.add(String(session.accountId || session.user || ""));
    }
  }
  for (const plane of ["xray", "ssh"] as const) {
    const report = Object.fromEntries(Object.entries(body.userIps)
      .filter(([id]) => sshIds.has(id) === (plane === "ssh")));
    recordUserIps(body.nodeId, report, body.userConns, plane, body.userIpBytes);
  }
}

/** Tail of an accepted beat: hourly accrual, IP registry, revision bump
 *  and the response contract handed back to the agent. */
export function finalizeBeat(body: Beat & { nodeId: string }): Record<string, unknown> {
  // Server-authoritative hourly accrual. Runs on EVERY accepted beat,
  // idle or not, using the beat's cumulative rxBytes/txBytes counters —
  // so the fleet history is complete even when no browser tab is open.
  accrueNodeHourly(body.nodeId, body);

  // Every accepted push advances the revision. Panels poll with ?rev= and
  // get a 40-byte "unchanged" answer while nothing new arrived — the
  // whole feed stays in memory, so no database work happens on reads.
  // Fleet-wide device registry + the surplus this node has to drop.
  recordHeartbeatIps(body);
  const ipBans = ipBansFor(body.nodeId);
  const policy = ipStrikePolicy();

  // Advance revision and broadcast to WS subscribers
  rev.v += 1;
  broadcastWS();

  const userSet = readNodeUserSet(body.nodeId);
  const sendUsers = Boolean(userSet && String(body.usersRev ?? "") !== userSet.rev);
  // The node reports the revision it is running. When that matches what the
  // panel mirrored, the node HAS the set — record it as confirmed so a push
  // that was only queued ("saved for heartbeat") stops reading as undelivered
  // on the node card once the node picks it up.
  if (userSet && !sendUsers && String(body.usersRev ?? "")) {
    try {
      confirmAppliedFromHeartbeat(body.nodeId, userSet.users as never, body.usersFailed);
    } catch {
      /* bookkeeping must never fail a heartbeat */
    }
  }
  const bannerRev = getBannerRev();
  const sendBanner = Boolean(bannerRev && String(body.bannerRev ?? "") !== bannerRev);
  const bannerBundle = sendBanner
    ? buildBannerBundle(body.nodeId, [
        ...(userSet?.users.ssh ?? []),
        ...(userSet?.users.xray ?? []),
        ...(userSet?.users.zivpn ?? []),
      ])
    : null;

  return ({
    ok: true,
    rev: rev.v,
    paired: Boolean(getNodePin(body.nodeId)?.fingerprint),
    ipBans,
    // The node needs the admin's ban window + never-ban allowlist, otherwise
    // it falls back to its own 10-minute default and the configured policy
    // silently does nothing.
    ipBanMinutes: policy.banMinutes,
    ipBanSafe: banSafeIps(policy.safeIps),
    forceBlock: fleetBlocks(),
    ...(() => {
      const b = benchRequestFor(body.nodeId, (body.bench as { reqId?: unknown } | null | undefined)?.reqId);
      return b ? { benchRequest: b } : {};
    })(),
    ...(sendUsers && userSet ? usersFragment(body.nodeId, getNodeSecret(body.nodeId), body.caps, userSet.rev, userSet.users) : {}),
    ...(bannerBundle ? { banner: bannerBundle } : {}),
    ...(() => {
      try {
        const r = realityAckFor(body.nodeId, body.realityRev);
        return r ? { realityKeys: r } : {};
      } catch {
        return {};
      }
    })(),
  });
}
