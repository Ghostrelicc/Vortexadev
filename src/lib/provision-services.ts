// Browser-safe helpers for the "Services running" step of the live
// provisioning card. Kept pure so the decision can be unit-tested.

export const CORE_SERVICES = ["xray", "ssh", "zivpn", "nginx"] as const;

/** How long after the installer finishes we still call it "starting". */
export const SERVICES_GRACE_MS = 90_000;

/** A heartbeat counts as live when it is recent by the browser clock OR when
 *  its timestamp moved recently (the node is beating even if the panel VPS
 *  clock and the admin's computer clock disagree). */
export function beatIsFresh(
  lastSeenAt: number | undefined,
  lastChangeObservedAt: number,
  now: number,
  windowMs = 90_000,
): boolean {
  if (!lastSeenAt) return false;
  if (now - lastSeenAt < windowMs) return true;
  return lastChangeObservedAt > 0 && now - lastChangeObservedAt < windowMs;
}

type SvcVal = { running?: boolean; installed?: boolean; state?: string } | boolean | undefined;
type SvcMap = Record<string, SvcVal> | null | undefined;

/** Names of core services that either the heartbeat or a direct probe report up. */
export function runningServices(beatSvc: SvcMap, probeSvc: SvcMap): string[] {
  const up = (m: SvcMap, k: string) => {
    const v = m?.[k];
    return typeof v === "boolean" ? v : !!v?.running;
  };
  return CORE_SERVICES.filter((k) => up(beatSvc, k) || up(probeSvc, k));
}

/** Core services the heartbeat explicitly reports as installed but stopped. */
export function stoppedServices(beatSvc: SvcMap): string[] {
  return CORE_SERVICES.filter((k) => {
    const v = beatSvc?.[k];
    return !!v && typeof v === "object" && v.installed === true && v.running !== true;
  }).map((k) => {
    const v = beatSvc?.[k] as { state?: string };
    return v?.state ? `${k} (${v.state})` : k;
  });
}

export type ServicesStep = { state: "done" | "active" | "wait" | "warn"; hint: string };

export function servicesStep(opts: {
  running: string[];
  installedStack: boolean;
  installedAt: number;
  now: number;
  probe: { state: "idle" | "probing" | "ok" | "fail"; detail: string };
  /** Heartbeat services map (to name stopped units). */
  reported?: SvcMap;
  /** Node is heartbeating live and the panel's own health check calls it online. */
  nodeOnline?: boolean;
}): ServicesStep {
  const { running, installedStack, installedAt, now, probe, reported, nodeOnline } = opts;
  if (running.length) return { state: "done", hint: `${running.join(" · ")} up` };
  if (!installedStack) return { state: "wait", hint: "pending install" };
  const stopped = stoppedServices(reported);
  // The node is heartbeating and nothing it reports is stopped: the same rule
  // the Nodes page uses to show it green. Never leave the card spinning then.
  if (nodeOnline && !stopped.length && probe.state !== "ok") {
    return { state: "done", hint: "node online — no stopped service reported" };
  }
  const inGrace = installedAt > 0 && now - installedAt < SERVICES_GRACE_MS;
  if (stopped.length && !inGrace) {
    return { state: "warn", hint: `stopped: ${stopped.join(", ")} — open the node and restart services` };
  }
  if (probe.state === "ok") {
    return { state: "warn", hint: "node answered but no VPN service is running — open the node and restart services" };
  }
  if (inGrace) return { state: "active", hint: "starting services on the node…" };
  if (probe.state === "fail") {
    return { state: "warn", hint: `node agent not answering (${probe.detail}) — retrying` };
  }
  if (installedAt > 0 && now - installedAt > SERVICES_GRACE_MS * 2) {
    return { state: "warn", hint: "the node has not reported its services yet — retrying" };
  }
  return { state: "active", hint: "checking services on the node…" };
}

/** Install percentage over the required steps only. The capacity benchmark
 *  runs on the node a minute or two after install; waiting for it left a
 *  finished install stuck at 83%. */
export function provisionPercent(phases: { state: string; optional?: boolean }[]): number {
  const required = phases.filter((p) => !p.optional);
  if (!required.length) return 100;
  return Math.round((required.filter((p) => p.state === "done").length / required.length) * 100);
}
