// Admin surface for the IP-strike system.
//
// Everything here is scoped to ONE account and, where relevant, ONE offending
// IP. There is deliberately no fleet-wide "unban this IP" action: an IP ban
// belongs to the account that earned it, so lifting it for one account must
// never change what any other account is allowed to do.
//
//   GET  /api/panel/ip-strikes            -> every live strike + appeals
//   GET  /api/panel/ip-strikes?user=alice -> that account's strike only
//   POST { action: "clear",       user }        -> clear the whole strike
//   POST { action: "clear-ban",   user }        -> lift the account restriction
//   POST { action: "unban-ip",    user, ip }    -> unban one offending IP
//   POST { action: "decide", user, decision }   -> appeal verdict

import { createFileRoute } from "@tanstack/react-router";

import {
  clearAccountBan,
  clearAllIpStrikes,
  clearIpStrikes,
  unbanAllIps,

  decideIpAppeal,
  readIpAppeals,
  readIpStrike,
  readIpStrikes,
  unbanIpForUser,
  type StrikeRow,
} from "@/lib/ip-strike.server";
import { ipStrikePolicy } from "@/lib/ip-strike-policy.server";
import { requireAdmin } from "@/lib/panel-security";
import { readSyncNodes } from "@/lib/node-sync.server";
import { getNodeBearer } from "@/lib/node-secret-vault.server";
import { internalAuthToken } from "@/lib/panel-security";

function panelOrigin(): string {
  const port = process.env.PORT || process.env.PANEL_PORT || "8080";
  return process.env.PANEL_ORIGIN || `http://127.0.0.1:${port}`;
}

/** Fan out an Unban to every remote node. The panel has no durable mapping of
 * an expired/old ban to one node, and node-side clear is idempotent, so this
 * is safer than leaving a stale kernel rule behind on a node that was briefly
 * serving the account. */
async function clearNodeBans(user: string, ip?: string): Promise<void> {
  const nodes = readSyncNodes().filter((node) => !node.isMaster);
  await Promise.allSettled(nodes.map(async (node) => {
    const host = String(node.panelDomain || node.ip || "").trim();
    if (!host) return;
    await fetch(`${panelOrigin()}/api/public/node-rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-token": internalAuthToken() },
      body: JSON.stringify({
        nodeId: node.id,
        host,
        fallbackHost: node.ip || undefined,
        port: Number(node.agentPort) || 8443,
        bearer: getNodeBearer(node.id) || undefined,
        method: "iplimit.clear_bans",
        payload: { user, ...(ip ? { ip } : {}) },
        timeoutMs: 10_000,
      }),
      signal: AbortSignal.timeout(12_000),
    });
  }));
}

const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

/** Shape one row the way the admin UI reads it: offending IP + remaining time. */
function view(row: StrikeRow, now = Date.now()) {
  const bans = row.bannedIps ?? {};
  const offending = Object.entries(bans)
    .filter(([, until]) => until > now)
    .map(([ip, until]) => ({ ip, until, remainingMs: until - now }))
    .sort((a, b) => b.until - a.until);
  const bannedUntil = offending.reduce((m, b) => Math.max(m, b.until), 0);
  return {
    ...row,
    offendingIps: offending,
    bannedUntil,
    accountBanned: Boolean(row.suspended),
    accountBanRemainingMs: row.suspended
      ? Math.max(0, (row.accountBanUntil ?? 0) - now)
      : 0,
    cooldownRemainingMs: Math.max(0, Math.max(bannedUntil, row.cooldownUntil) - now),
  };
}

export const Route = createFileRoute("/api/panel/ip-strikes")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;
        const user = new URL(request.url).searchParams.get("user");
        const policy = ipStrikePolicy();
        if (user) {
          const row = readIpStrike(user);
          return new Response(
            JSON.stringify({ ok: true, policy, row: row ? view(row) : null }),
            { headers: jsonHeaders },
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            policy,
            rows: readIpStrikes().map((r) => view(r)),
            appeals: readIpAppeals(),
          }),
          { headers: jsonHeaders },
        );
      },

      POST: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        let body: { action?: string; user?: string; ip?: string; decision?: string; reply?: string };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json({ ok: false, error: "invalid_json" }, { status: 400 });
        }

        const action = String(body?.action ?? "");
        // Fleet-wide maintenance actions come first: they take no user.
        if (action === "unban-all") {
          const rows = readIpStrikes();
          await Promise.all(rows.map((row) => clearNodeBans(row.user)));
          return Response.json({ ok: true, removed: unbanAllIps() });
        }
        if (action === "clear-all") {
          return Response.json({ ok: true, cleared: clearAllIpStrikes() });
        }

        const user = String(body?.user ?? "").trim();
        if (!user) return Response.json({ ok: false, error: "user_required" }, { status: 400 });


        switch (String(body?.action ?? "")) {
          case "clear": {
            // Clears strikes, the account restriction AND every offending-IP
            // ban of THIS account. Other accounts keep their own state.
            await clearNodeBans(user);
            clearIpStrikes(user, true);
            return Response.json({ ok: true, cleared: true });
          }
          case "clear-ban": {
            const changed = clearAccountBan(user);
            return Response.json({ ok: true, changed, row: readIpStrike(user) });
          }
          case "unban-ip": {
            const ip = String(body?.ip ?? "").trim();
            if (!ip) return Response.json({ ok: false, error: "ip_required" }, { status: 400 });
            await clearNodeBans(user, ip);
            const changed = unbanIpForUser(user, ip);
            const row = readIpStrike(user);
            return Response.json({ ok: true, changed, row: row ? view(row) : null });
          }
          case "decide": {
            const decision = String(body?.decision ?? "");
            if (!["reactivated", "deleted", "rejected"].includes(decision)) {
              return Response.json({ ok: false, error: "bad_decision" }, { status: 400 });
            }
            const appeal = decideIpAppeal(
              user,
              decision as "reactivated" | "deleted" | "rejected",
              body?.reply,
            );
            return Response.json({ ok: true, appeal });
          }
          default:
            return Response.json({ ok: false, error: "unknown_action" }, { status: 400 });
        }
      },
    },
  },
});
