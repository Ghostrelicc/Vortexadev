import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireAdmin } from "@/lib/panel-security";
import { agentCallFrom } from "@/lib/fleet.server";
import { pushUsersForAccount, reconcileScopes } from "@/lib/node-sync.server";

const Body = z.object({
  scope: z.object({
    nodes: z.array(z.string().trim().min(1)).max(500),
    restricted: z.literal(true),
    protocols: z.array(z.string()).optional(),
    protoByNode: z.record(z.string(), z.array(z.string())).optional(),
  }).optional(),
  scopes: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Server-owned account delivery entry point. The durable registry and scope
 * table decide the targets; the browser only identifies the changed account.
 */
export const Route = createFileRoute("/api/accounts/$id/push-users")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        try {
          const parsed = Body.safeParse(await request.json().catch(() => ({})));
          if (!parsed.success) {
            return Response.json({ ok: false, error: "invalid assignment" }, { status: 400 });
          }
          // Adopt every other account's node picks the panel is missing, so the
          // rebuilt node list keeps existing accounts instead of replacing them.
          reconcileScopes(parsed.data.scopes);
          const results = await pushUsersForAccount(
            params.id,
            agentCallFrom(request),
            parsed.data.scope,
          );
          return Response.json({ ok: results.every((result) => result.ok), results });
        } catch (error) {
          return Response.json(
            { ok: false, error: (error as Error).message || "account push failed", results: [] },
            { status: 502 },
          );
        }
      },
    },
  },
});