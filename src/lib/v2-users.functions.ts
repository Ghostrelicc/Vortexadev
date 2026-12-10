import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

const UserPageParams = z.object({
  limit: z.number().optional(),
  offset: z.number().optional(),
  sort: z.string().optional(),
  status: z.string().optional(),
  q: z.string().optional(),
});

export const getV2Users = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => UserPageParams.parse(d ?? {}))
  .handler(async ({ data }) => {
    const request = getRequest();
    const { requireAdmin } = await import("@/lib/panel-security");
    if (requireAdmin(request)) throw new Error("unauthorized");

    const { relationalDbAvailable } = await import("@/lib/db/pool.server");
    if (!relationalDbAvailable()) return { ok: false as const, items: [], total: 0, summary: null };

    const { listUsers, userFilter, userSummary } = await import("@/lib/db/users.repo.server");
    const url = new URL("http://local/v2/users");
    for (const [k, v] of Object.entries(data)) if (v !== undefined) url.searchParams.set(k, String(v));

    const [pageResult, summary] = await Promise.all([listUsers(userFilter(url)), userSummary()]);
    return { ok: true as const, ...pageResult, summary };
  });

export const getV2UserUsage = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) =>
    z.object({ username: z.string(), days: z.number().optional() }).parse(d),
  )
  .handler(async ({ data }) => {
    const request = getRequest();
    const { requireAdmin } = await import("@/lib/panel-security");
    if (requireAdmin(request)) throw new Error("unauthorized");

    const { relationalDbAvailable, pageParams } = await import("@/lib/db/pool.server");
    if (!relationalDbAvailable()) return { ok: false as const, items: [], total: 0 };

    const { rangeParams, userUsage } = await import("@/lib/db/traffic.repo.server");
    const url = new URL("http://local/v2/users");
    if (data.days) url.searchParams.set("days", String(data.days));
    const result = await userUsage(data.username, rangeParams(url, pageParams(url)));
    return { ok: true as const, ...result };
  });
