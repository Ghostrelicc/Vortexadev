import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

const PageParams = z.object({
  limit: z.number().optional(),
  offset: z.number().optional(),
  sort: z.string().optional(),
  status: z.string().optional(),
  q: z.string().optional(),
});

export const getV2Nodes = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => PageParams.parse(d ?? {}))
  .handler(async ({ data }) => {
    const request = getRequest();
    const { requireAdmin } = await import("@/lib/panel-security");
    if (requireAdmin(request)) throw new Error("unauthorized");

    const { relationalDbAvailable } = await import("@/lib/db/pool.server");
    if (!relationalDbAvailable()) return { ok: false as const, items: [], total: 0, summary: null };

    const { listNodes, nodeFilter, nodeSummary } = await import("@/lib/db/nodes.repo.server");
    const url = new URL("http://local/v2/nodes");
    for (const [k, v] of Object.entries(data)) if (v !== undefined) url.searchParams.set(k, String(v));

    const [pageResult, summary] = await Promise.all([listNodes(nodeFilter(url)), nodeSummary()]);
    return { ok: true as const, ...pageResult, summary };
  });
