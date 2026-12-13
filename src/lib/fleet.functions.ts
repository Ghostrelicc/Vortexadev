// Server-function surface for fleet capacity, quota and IP-limit policy.
//
// Thin wrappers only: every runtime helper lives in `fleet.server.ts` (server
// state + agent calls) or `fleet-math.ts` (pure math). The server modules are
// loaded INSIDE the handlers so nothing server-only can leak into the client
// bundle when this module is imported from a component.

import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

const CapacityInput = z.object({
  perUserMbps: z.number().positive().max(10_000),
  oversubscription: z.number().min(1).max(1_000),
});

export const getFleetCapacity = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const { requireAdmin } = await import("@/lib/panel-security");
  const denied = requireAdmin(request);
  if (denied) throw denied;
  const { fleetCapacity, readCapacitySettings } = await import("@/lib/fleet.server");
  return { settings: readCapacitySettings(), capacity: fleetCapacity() };
});

export const setFleetCapacitySettings = createServerFn({ method: "POST" })
  .validator((input: unknown) => CapacityInput.parse(input))
  .handler(async ({ data }) => {
    const request = getRequest();
    const { requireAdmin } = await import("@/lib/panel-security");
    const denied = requireAdmin(request);
    if (denied) throw denied;
    const { fleetCapacity, writeCapacitySettings } = await import("@/lib/fleet.server");
    const settings = writeCapacitySettings(data);
    return { settings, capacity: fleetCapacity(settings) };
  });

export const getQuotaReport = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const { requireAdmin } = await import("@/lib/panel-security");
  const denied = requireAdmin(request);
  if (denied) throw denied;
  const { agentCallFrom, quotaReport } = await import("@/lib/fleet.server");
  return quotaReport(agentCallFrom(request));
});

export const runIpLimitEnforcement = createServerFn({ method: "POST" }).handler(async () => {
  const request = getRequest();
  const { requireAdmin } = await import("@/lib/panel-security");
  const denied = requireAdmin(request);
  if (denied) throw denied;
  const { agentCallFrom, runIpLimitActions } = await import("@/lib/fleet.server");
  return { actions: await runIpLimitActions(agentCallFrom(request)) };
});

/**
 * What the always-on policy worker has done — the panel reads this instead of
 * enforcing anything itself.
 */
export const getAutomationJournal = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const { requireAdmin } = await import("@/lib/panel-security");
  const denied = requireAdmin(request);
  if (denied) throw denied;
  const { readAutomationJournal } = await import("@/lib/fleet-automation.server");
  const j = readAutomationJournal();
  return { lastRunAt: j.lastRunAt, runningSince: j.runningSince ?? null, lastError: j.lastError ?? null, events: j.events.slice(0, 100) };
});

/** Manual "run the policy pass now" for an impatient admin. */
export const runAutomationNow = createServerFn({ method: "POST" }).handler(async () => {
  const request = getRequest();
  const { requireAdmin } = await import("@/lib/panel-security");
  const denied = requireAdmin(request);
  if (denied) throw denied;
  const { runAutomationPass } = await import("@/lib/fleet-automation.server");
  const { agentCallFrom } = await import("@/lib/fleet.server");
  return { events: await runAutomationPass(agentCallFrom(request)) };
});

const BenchRequestInput = z.object({ nodeId: z.string().min(1).max(128) });

/**
 * "Run benchmark" for a remote node. The panel does not run anything on the
 * node: it only queues a request id that the next heartbeat reply carries; the
 * node runs its own ~2 min speed test and reports the result in a later beat.
 */
export const requestNodeBenchmark = createServerFn({ method: "POST" })
  .validator((input: unknown) => BenchRequestInput.parse(input))
  .handler(async ({ data }) => {
    const request = getRequest();
    const { requireAdmin } = await import("@/lib/panel-security");
    const denied = requireAdmin(request);
    if (denied) throw denied;
    if (process.env.AGENT_URL) {
      const { agentCallFrom, agentFetch } = await import("@/lib/fleet.server");
      const result = await agentFetch<{ id: string; at: number }>(
        agentCallFrom(request), `/nodes/${encodeURIComponent(data.nodeId)}/benchmark`, { method: "POST" },
      );
      if (!result?.id) throw new Error("The panel agent could not queue the benchmark.");
      return result;
    }
    const { requestBench } = await import("@/lib/heartbeat/bench-request.server");
    return requestBench(data.nodeId);
  });
