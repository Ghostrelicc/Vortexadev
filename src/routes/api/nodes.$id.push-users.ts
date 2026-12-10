// Single entry point for "send this node its user set".
//
// There used to be two independent builders: one in the admin's browser
// (localStorage accounts + scopes + a browser-resolved policy) and one in the
// panel process. Two builders means two answers, and a node that was last
// touched by a tab disagreed with a node last touched by the worker — the
// duplicated-usage / drifting-account class of bug. The browser now POSTs here
// and the panel does the building, so every node is fed by exactly one source.

import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import {
  pushUsersToNode,
  findSyncNode,
  upsertSyncNode,
  reconcileScopes,
  markNodeProvisionedForScopes,
  type SyncNodeRow,
} from "@/lib/node-sync.server";
import { readNodeUserSet } from "@/lib/heartbeat/user-sets.server";

export const Route = createFileRoute("/api/nodes/$id/push-users")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        const body = (await request.json().catch(() => ({}))) as {
          node?: SyncNodeRow;
          allowEmpty?: boolean;
          freshOutbounds?: boolean;
          /** The caller's account->node assignments, so an assignment whose
           *  mirror write never landed still reaches the builder. */
          scopes?: Record<string, unknown>;
        };

        // Resolve by uuid first, label second (see findSyncNode).
        let node = findSyncNode(params.id);
        if (!node) {
          // The browser mirrors registry writes to the server fire-and-forget,
          // so "create a node, immediately push users" used to 404 while the
          // mirror was still in flight. Accept the row the caller already has
          // and adopt it instead of failing the push.
          if (body?.node && (body.node.uuid === params.id || body.node.id === params.id)) {
            node = upsertSyncNode(body.node);
          }
        }
        if (!node) {
          return Response.json({ ok: false, detail: "unknown node" }, { status: 404 });
        }

        // Adopt assignments the panel's map is missing BEFORE building the set,
        // then make sure this node counts as provisioned when a scope names it.
        // Otherwise the push is held with "account has no assigned node" even
        // though the account page shows the node ticked.
        reconcileScopes(body?.scopes);
        markNodeProvisionedForScopes(node);
        node = findSyncNode(node.uuid || node.id) ?? node;

        const r = await pushUsersToNode(node, undefined, {
          allowEmpty: body?.allowEmpty === true,
          freshOutbounds: body?.freshOutbounds === true,
        });

        // Hand back the names that actually went out so the node page can keep
        // showing "who is on this node" without recomputing the set itself.
        const set = readNodeUserSet(node.id)?.users as
          | { xray?: Array<{ username?: unknown }>; ssh?: Array<{ username?: unknown }>; zivpn?: Array<{ username?: unknown }> }
          | undefined;
        const names = (list?: Array<{ username?: unknown }>) =>
          (list ?? []).map((u) => String(u?.username ?? "")).filter(Boolean);

        return Response.json({
          ok: r.ok,
          detail: r.detail,
          counts: r.counts,
          mirrored: r.mirrored,
          applied: r.applied === true,
          // Distinguishes "kept the last good set on purpose" from a real
          // delivery failure, and says whether an assignment fixes it.
          held: r.held === true,
          needsAssignment: r.needsAssignment === true,
          unassigned: r.unassigned ?? [],
          users: { xray: names(set?.xray), ssh: names(set?.ssh), zivpn: names(set?.zivpn) },
        });
      },
    },
  },
});
