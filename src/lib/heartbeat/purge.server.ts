import { forgetFleetSyncUsers } from "@/lib/fleet-sync.server";
import { readArchivedUsage } from "@/lib/heartbeat/feed-snapshot.server";
import { archived, beats, fleetIps, nodeEvents, nodeHourly, nodeLastCounters, retiredHourly, rev, userDaily, userSeries, userSets, userTotals, userTotalsByProto } from "@/lib/heartbeat/state.server";
import type { NodeHourlyBucket } from "@/lib/heartbeat/types";
import { addArchivedForNode, deleteArchivedForNode, deleteResetRebase, deleteRetiredRaw, deleteSshRawBaseline, retainRetiredRawUsers, retainSshRawBaselineUsers } from "@/lib/heartbeat/usage-ledger.server";
import { num } from "@/lib/heartbeat/util.server";
import { clearIpStrikes } from "@/lib/ip-strike.server";
import { tombstoneNode } from "@/lib/node-tombstone.server";
import { requireAdmin } from "@/lib/panel-security";
import { persist } from "@/lib/panel-store.server";
import { sshLoginNames } from "@/lib/ssh-login";
import { forgetMasterBaselineUsers } from "@/routes/api/public/master-baseline";
import { deleteNodePin } from "@/routes/api/public/node-handshake";


/** Purge / reset handler shared by DELETE and the POST alias at
 * /api/public/usage-reset — some reverse proxies answer 400 to a DELETE that
 * carries a JSON body, which made "reset traffic" silently keep the old bytes. */
export async function purgeUsage(request: Request): Promise<Response> {
        const _bad = requireAdmin(request);
        if (_bad) return _bad;
        let body: {
          nodeId?: string;
          username?: string;
          usernames?: string[];
          group?: string;
          // "reset" = zero this account's usage everywhere (admin reset, plan
          // renewal, daily reset) while keeping identity-scoped state such as
          // presence, sessions and the event feed. Default is a full delete.
          mode?: "delete" | "reset";
          // Stable account ids. IDENTITY RULE: ids are the authoritative key —
          // usernames are recyclable labels, ids are not. Every ledger row,
          // series row and watermark stored under an id is cleared here, which
          // is what stops a recreated `ibrahim` from inheriting the deleted
          // `ibrahim`'s bytes.
          accountIds?: string[];
          split?: { xray?: number; ssh?: number; zivpn?: number };
        } = {};

        try {
          body = (await request.json()) as typeof body;
        } catch {
          /* empty body */
        }

        const group = body.group === "ssh" || body.group === "zivpn" ? body.group : "xray";
        const isReset = body.mode === "reset";
        // A RESET targets one account, and two accounts can share a username
        // across planes (SSH "ibrahim" + VLESS "ibrahim"). When the caller says
        // which plane it is resetting, touch only that plane so the twin keeps
        // its counters.
        const resetPlane: "xray" | "ssh" | "zivpn" | undefined =
          isReset && body.group ? group : undefined;

        const names = new Set(
          [body.username, ...(Array.isArray(body.usernames) ? body.usernames : [])]
            .map((n) => String(n ?? ""))
            .filter(Boolean),
        );
        // The node ledgers SSH bytes under the Linux login (`grvpn-<name>`),
        // so an SSH delete that only names the panel username would leave the
        // SSH half of the account behind for the next user of that name.
        // `grvpn-<name>` is an SSH-ONLY identity: never expand into it for an
        // Xray/ZIVPN request (vless/vmess/trojan/shadowsocks) — delete OR
        // reset — or the SSH twin of the same username loses its counters.
        const plane: "xray" | "ssh" | "zivpn" | undefined = body.group ? group : undefined;
        if (!plane || plane === "ssh")
          for (const n of [...names]) for (const alias of sshLoginNames(n)) names.add(alias);

        // Account ids are ledger keys in their own right: Xray books stats under
        // the account id (its client `email`) and the SSH Linux logins are
        // derived from the id, so every spelling must be purged.
        for (const raw of Array.isArray(body.accountIds) ? body.accountIds : []) {
          const id = String(raw ?? "").trim();
          if (!id) continue;
          names.add(id);
          if (!plane || plane === "ssh") for (const alias of sshLoginNames(id, id)) names.add(alias);
        }

        let moved = 0;
        // Per-protocol bytes we retire, measured from the server's OWN ledger
        // (authoritative) rather than whatever split the caller guessed.
        const movedByProto = { xray: 0, ssh: 0, zivpn: 0 };

        if (body.nodeId) {
          const nodeId = String(body.nodeId);
          // Remember the delete so the node's still-running agent cannot beat
          // itself straight back into the fleet. A usage RESET is not a delete.
          if (!isReset) tombstoneNode(nodeId, beats.get(nodeId)?.nodeUuid ?? "");
          // USAGE RULE: deleting a node must NEVER reduce anyone's usage.
          // The per-user bytes this node measured are re-keyed onto a retired
          // ledger (`<nodeId>#retired`) instead of being dropped, so every
          // account keeps the 10 GB it moved here and the dashboard's combined
          // figure stays exactly where it was. They are deliberately NOT folded
          // into `archived` — that would count the same bytes twice.
          const retiredKey = `${nodeId}#retired`;
          const ledger = userTotals.get(nodeId);
          if (ledger && Object.keys(ledger).length) {
            const keep = { ...(userTotals.get(retiredKey) ?? {}) };
            for (const [user, v] of Object.entries(ledger)) keep[user] = num(keep[user]) + num(v);
            userTotals.set(retiredKey, keep);
            persist.saveUserTotals(retiredKey, keep);
          }
          const protoLedger = userTotalsByProto.get(nodeId);
          if (protoLedger && Object.keys(protoLedger).length) {
            const keep = { ...(userTotalsByProto.get(retiredKey) ?? {}) };
            for (const [user, v] of Object.entries(protoLedger)) {
              const prev = keep[user] ?? { xray: 0, ssh: 0, zivpn: 0 };
              keep[user] = {
                xray: num(prev.xray) + Math.max(0, num(v?.xray)),
                ssh: num(prev.ssh) + Math.max(0, num(v?.ssh)),
                zivpn: num(prev.zivpn) + Math.max(0, num(v?.zivpn)),
              };
            }
            userTotalsByProto.set(retiredKey, keep);
            persist.saveUserTotalsByProto(retiredKey, keep);
          }

          // Task 4: fold the node's hourly buckets into the SHARED retired
          // archive BEFORE deleting them. Every admin (not just the one who
          // clicked delete) now sees the same post-delete graph.
          const hourly = nodeHourly.get(nodeId) ?? {};
          for (const bucket of Object.values(hourly)) {
            const existing = retiredHourly.get(bucket.t);
            const merged: NodeHourlyBucket = existing
              ? {
                  t: bucket.t,
                  rxBytes: existing.rxBytes + bucket.rxBytes,
                  txBytes: existing.txBytes + bucket.txBytes,
                  xrayRxBytes: existing.xrayRxBytes + bucket.xrayRxBytes,
                  xrayTxBytes: existing.xrayTxBytes + bucket.xrayTxBytes,
                  sshRxBytes: existing.sshRxBytes + bucket.sshRxBytes,
                  sshTxBytes: existing.sshTxBytes + bucket.sshTxBytes,
                  zivpnRxBytes: existing.zivpnRxBytes + bucket.zivpnRxBytes,
                  zivpnTxBytes: existing.zivpnTxBytes + bucket.zivpnTxBytes,
                }
              : { ...bucket };
            retiredHourly.set(bucket.t, merged);
            persist.addRetiredHourly(bucket);
          }

          userTotals.delete(nodeId);
          userTotalsByProto.delete(nodeId);
          beats.delete(nodeId);
          deleteSshRawBaseline(nodeId);
          deleteRetiredRaw(nodeId);
          deleteResetRebase(nodeId);
          deleteNodePin(nodeId);
          userSets.delete(nodeId);
          // Drop server-side history state for a deleted node too, otherwise
          // the next node reusing that id would pick up stale baselines.
          nodeLastCounters.delete(nodeId);
          nodeHourly.delete(nodeId);
          // Per-node attribution of already-deleted users goes with the node,
          // but those bytes remain in the fleet-wide `archived` total (they
          // were booked there when each user was deleted), so the combined
          // dashboard figure does not drop.
          deleteArchivedForNode(nodeId);
          // Cascade the delete to disk. deleteNode is transactional so we
          // never end up half-deleted if the process dies mid-purge.
          persist.deleteNode(nodeId);
        }

        if (names.size) {
          // Names that still carry bytes on ANOTHER plane (an SSH and an Xray
          // account sharing a username). Their username-keyed history belongs
          // to both, so a plane-scoped reset leaves it alone.
          const twinNames = new Set<string>();
          if (resetPlane) {
            for (const ledger of userTotalsByProto.values()) {
              for (const name of names) {
                const v = ledger[name];
                if (!v) continue;
                const others = (["xray", "ssh", "zivpn"] as const)
                  .filter((p) => p !== resetPlane)
                  .reduce((s, p) => s + Math.max(0, num(v[p])), 0);
                if (others > 0) twinNames.add(name);
              }
            }
          }
          for (const name of names) {
            if (!twinNames.has(name)) {
              userSeries.delete(name);
              fleetIps.delete(name);
              userDaily.delete(name);
              // Wipe the durable rows too — otherwise the next panel restart
              // would hydrate the deleted account's history straight back in.
              persist.deleteUser(name);
            }
            // Enforcement history (IP strikes, suspensions, queued actions)
            // must not follow the username into a brand-new account.
            try {
              clearIpStrikes(name);
            } catch {
              /* strike store unavailable — nothing to clear */
            }
          }

          // Raw SSH counter watermarks stay put (see the function comment):
          // that is what stops a recreated account from being credited the
          // deleted user's lifetime SSH bytes on the node's next report.
          if (!resetPlane || resetPlane === "ssh") retainSshRawBaselineUsers(names);
          // Same idea on the per-protocol ledger: remember the raw cumulative the
          // nodes currently report for these names, so the next account created
          // with the same username is credited only what it earns above it.
          retainRetiredRawUsers(names, resetPlane);

          // Server-side presence rows (last connected node / last IP / "offline
          // for") are keyed by username and survived for 7 days, so a new
          // account with a reused name inherited the old one's connection card
          // on every browser. Drop them here — but a usage RESET keeps the
          // identity, so presence and the event feed stay.
          if (!isReset) forgetFleetSyncUsers(names);
          // The master (panel VPS) delta baseline is keyed `${group}:${user}`.
          // A stale high watermark there would swallow the new account's first
          // megabytes on the local node.
          forgetMasterBaselineUsers(names);
          // Node events naming the user go as well.
          if (!isReset)
            for (let i = nodeEvents.length - 1; i >= 0; i--) {
              if (nodeEvents[i]?.user && names.has(String(nodeEvents[i].user)))
                nodeEvents.splice(i, 1);
            }

          for (const [nodeId, ledger] of userTotals) {
            let touched = false;
            let nodeMoved = 0;
            const proto = userTotalsByProto.get(nodeId) ?? {};
            for (const name of names) {
              if (ledger[name] === undefined) continue;
              if (resetPlane) {
                // Plane-scoped reset: drop only this plane's bytes from the
                // combined figure so a same-named twin keeps its own traffic.
                const planeBytes = Math.max(0, num(proto?.[name]?.[resetPlane]));
                const rest = Math.max(0, num(ledger[name]) - planeBytes);
                moved += planeBytes;
                nodeMoved += planeBytes;
                if (rest > 0) ledger[name] = rest;
                else delete ledger[name];
                touched = true;
                continue;
              }
              moved += num(ledger[name]);
              nodeMoved += num(ledger[name]);
              delete ledger[name];
              touched = true;
            }
            if (touched) {
              userTotals.set(nodeId, ledger);
              persist.saveUserTotals(nodeId, ledger);
            }
            // Keep the retired bytes visible on the node that carried them.
            if (nodeMoved > 0)
              addArchivedForNode(nodeId, { total: nodeMoved, xray: 0, ssh: 0, zivpn: 0 });
          }
          // Same purge on the per-protocol ledger — otherwise per-protocol
          // usage would still credit the deleted username's bytes forever.
          for (const [nodeId, ledger] of userTotalsByProto) {
            let touched = false;
            const nodeProto = { total: 0, xray: 0, ssh: 0, zivpn: 0 };
            for (const name of names) {
              if (ledger[name] === undefined) continue;
              const v = ledger[name];
              if (resetPlane) {
                const planeBytes = Math.max(0, num(v?.[resetPlane]));
                movedByProto[resetPlane] += planeBytes;
                nodeProto[resetPlane] += planeBytes;
                const rest = { ...v, [resetPlane]: 0 };
                if (num(rest.xray) + num(rest.ssh) + num(rest.zivpn) > 0) ledger[name] = rest;
                else delete ledger[name];
                touched = true;
                continue;
              }
              movedByProto.xray += Math.max(0, num(v?.xray));
              movedByProto.ssh += Math.max(0, num(v?.ssh));
              movedByProto.zivpn += Math.max(0, num(v?.zivpn));
              nodeProto.xray += Math.max(0, num(v?.xray));
              nodeProto.ssh += Math.max(0, num(v?.ssh));
              nodeProto.zivpn += Math.max(0, num(v?.zivpn));
              delete ledger[name];
              touched = true;
            }
            if (touched) {
              userTotalsByProto.set(nodeId, ledger);
              persist.saveUserTotalsByProto(nodeId, ledger);
            }
            if (nodeProto.xray + nodeProto.ssh + nodeProto.zivpn > 0)
              addArchivedForNode(nodeId, nodeProto);
          }

          // Drop them from the live "who is online" lists and the session
          // table too, so a recreated user never shows a stale connection.
          for (const [nodeId, entry] of beats) {
            const hitOnline = entry.onlineUsers?.some((u) => names.has(u));
            const hitSession = entry.sessions?.some((s) => names.has(String(s.user ?? "")));
            const hitDelta = Object.keys(entry.userDelta ?? {}).some((u) => names.has(u));
            if (!hitOnline && !hitSession && !hitDelta) continue;
            const userDelta = { ...(entry.userDelta ?? {}) };
            for (const name of names) delete userDelta[name];
            const next = {
              ...entry,
              onlineUsers: (entry.onlineUsers ?? []).filter((u) => !names.has(u)),
              sessions: (entry.sessions ?? []).filter((s) => !names.has(String(s.user ?? ""))),
              userDelta,
            };
            beats.set(nodeId, next);
            persist.saveBeat(nodeId, next);
          }
        }

        if (moved > 0) {
          archived.total += moved;
          // Prefer the server's own per-protocol ledger for the split; fall back
          // to the caller's measurement, then to the account group. Either way
          // the parts are normalised so they add up to exactly `moved`.
          const ledgerSum = movedByProto.xray + movedByProto.ssh + movedByProto.zivpn;
          const sx = ledgerSum > 0 ? movedByProto.xray : Math.max(0, num(body.split?.xray));
          const ss = ledgerSum > 0 ? movedByProto.ssh : Math.max(0, num(body.split?.ssh));
          const sz = ledgerSum > 0 ? movedByProto.zivpn : Math.max(0, num(body.split?.zivpn));
          const sum = sx + ss + sz;
          if (sum > 0) {
            const k = moved / sum; // normalise so the parts always add up to `moved`
            archived.xray += sx * k;
            archived.ssh += ss * k;
            archived.zivpn += sz * k;
          } else {
            archived[group] += moved;
          }
          persist.saveArchived(archived);
        }
        rev.v += 1;
        return Response.json({
          ok: true,
          rev: rev.v,
          archivedBytes: moved,
          archived: readArchivedUsage(),
        });
}
