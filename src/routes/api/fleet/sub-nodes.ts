import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { requireAdmin } from "@/lib/panel-security";
import { agentCallFrom, agentFetch } from "@/lib/fleet.server";
import { kvGet } from "@/lib/panel-store.server";
import { nodeCustomConfigs } from "@/lib/node-configs.server";

/**
 * Mirror the panel's node fleet (and per-account node scope) into the MASTER
 * agent, which renders the public /sub/<token> subscription.
 *
 * THE "subscription shows one node" BUG. The browser has always POSTed here
 * (see fleet-sub-sync.ts), but the panel had no such route — nginx sends
 * /api/* to the panel app, not to the agent — so every mirror attempt 404'd.
 * With `fleet.subNodes` empty the agent could only advertise the box it runs
 * on, so an account assigned to five nodes still imported ONE server into
 * Xray. This route forwards the payload to the agent on loopback.
 */
const Body = z.object({
  nodes: z.array(z.record(z.string(), z.unknown())).max(2000).optional(),
  scopes: z.record(z.string(), z.array(z.string())).optional(),
  scopesMerge: z.boolean().optional(),
  configs: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
  accountConfigs: z.record(z.string(), z.array(z.string())).optional(),
});

export const Route = createFileRoute("/api/fleet/sub-nodes")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = requireAdmin(request);
        if (denied) return denied;

        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return Response.json({ ok: false, error: "invalid fleet payload" }, { status: 400 });
        }
        const savedAccountConfigs = kvGet("panel:kv:accountConfigs.v1");
        const nodes = parsed.data.nodes;
        const configs = nodes?.flatMap((node) =>
          typeof node.id === "string"
            ? nodeCustomConfigs({
                id: node.id,
                uuid: Array.isArray(node.aliases) ? node.aliases.find((ref) => typeof ref === "string" && ref !== node.id) : undefined,
              }).filter((config) => config.enabled)
            : [],
        );
        const result = await agentFetch<Record<string, unknown>>(
          agentCallFrom(request),
          "/fleet/sub-nodes",
          {
            method: "POST",
            body: JSON.stringify({
              ...parsed.data,
              configs,
              accountConfigs: savedAccountConfigs ?? undefined,
              replaceAccountConfigs: savedAccountConfigs != null,
            }),
          },
        );
        if (!result) {
          return Response.json({ ok: false, error: "agent unreachable" }, { status: 502 });
        }
        return Response.json({ ok: true, ...result });
      },
    },
  },
});
