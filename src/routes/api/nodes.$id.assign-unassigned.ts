// One-click repair for "accounts exist but nothing is assigned to any node".
//
// POST /api/nodes/<uuid-or-label>/assign-unassigned
//
// Writes the missing account->node scope entries SERVER-SIDE (the panel KV is
// what the user-set builder reads) and then performs the push. Accounts that
// already name at least one node are never touched, so this can only ever fill
// a gap — it cannot widen an existing assignment.

import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import {
  adoptUnassignedAccounts,
  findSyncNode,
  pushUsersToNode,
  AccountSourceUnavailableError,
} from "@/lib/node-sync.server";

export const Route = createFileRoute("/api/nodes/$id/assign-unassigned")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        const node = findSyncNode(params.id);
        if (!node) return Response.json({ ok: false, detail: "unknown node" }, { status: 404 });

        try {
          const { assigned } = await adoptUnassignedAccounts(node);
          if (!assigned.length) {
            return Response.json({
              ok: true,
              assigned,
              detail: "every account already has a node assignment",
            });
          }
          // The freshly assigned accounts are now scoped here, so this push
          // carries a real (non-empty) set and the wipe guard stays out of it.
          const pushed = await pushUsersToNode(node);
          return Response.json({
            ok: pushed.ok,
            assigned,
            counts: pushed.counts,
            detail: pushed.detail,
          });
        } catch (e) {
          if (e instanceof AccountSourceUnavailableError) {
            return Response.json(
              { ok: false, detail: "account source unavailable (agent /accounts did not answer)" },
              { status: 503 },
            );
          }
          throw e;
        }
      },
    },
  },
});
