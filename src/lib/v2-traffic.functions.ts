import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

export const getV2Traffic = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => z.object({ days: z.number().optional() }).parse(d ?? {}))
  .handler(async ({ data }) => {
    const request = getRequest();
    const { requireAdmin } = await import("@/lib/panel-security");
    if (requireAdmin(request)) throw new Error("unauthorized");

    const { relationalDbAvailable } = await import("@/lib/db/pool.server");
    const zero = { up: 0, down: 0, total: 0 };
    if (!relationalDbAvailable()) {
      return { ok: false as const, at: Date.now(), today: zero, week: zero, month: zero };
    }

    const { fleetUsageTotal, HOUR_MS } = await import("@/lib/db/traffic.repo.server");
    const now = Date.now();
    const windowTotal = async (from: number) => {
      const t = await fleetUsageTotal(from, now);
      return { up: t.up, down: t.down, total: t.up + t.down };
    };
    const [today, week, month, custom] = await Promise.all([
      windowTotal(now - 24 * HOUR_MS),
      windowTotal(now - 7 * 24 * HOUR_MS),
      windowTotal(now - 30 * 24 * HOUR_MS),
      data.days ? windowTotal(now - data.days * 24 * HOUR_MS) : Promise.resolve(null),
    ]);

    return {
      ok: true as const,
      at: now,
      today,
      week,
      month,
      ...(custom ? { custom: { days: data.days!, ...custom } } : {}),
    };
  });
