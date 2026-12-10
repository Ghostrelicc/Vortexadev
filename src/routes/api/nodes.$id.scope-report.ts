// Diagnostics for "this node has zero xray users".
//
// GET /api/nodes/<uuid-or-label>/scope-report
//
// Answers, per account, whether it would be pushed to this node and why not —
// using the SAME shared matcher and protocol gates as buildNodeUserSet(), so
// the report can never disagree with what actually gets pushed. Admin-only:
// it lists account usernames.

import { createFileRoute } from "@tanstack/react-router";
import { requireAdmin } from "@/lib/panel-security";
import {
  explainNodeUserSet,
  findSyncNode,
  AccountSourceUnavailableError,
} from "@/lib/node-sync.server";

export const Route = createFileRoute("/api/nodes/$id/scope-report")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        const node = findSyncNode(params.id);
        if (!node) return Response.json({ ok: false, detail: "unknown node" }, { status: 404 });

        try {
          const report = await explainNodeUserSet(node);
          const url = new URL(request.url);
          const only = url.searchParams.get("only"); // "excluded" | "included"
          const verdicts =
            only === "excluded"
              ? report.verdicts.filter((v) => !v.included)
              : only === "included"
                ? report.verdicts.filter((v) => v.included)
                : report.verdicts;
          return Response.json({ ok: true, ...report, verdicts });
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
