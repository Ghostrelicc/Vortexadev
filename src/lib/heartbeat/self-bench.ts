import type { NodeSelfBench } from "@/lib/heartbeat/types";

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) && x >= 0 ? x : 0;
};

/** Validate the node's self-benchmark from a heartbeat; null when absent/garbage. */
export function sanitizeSelfBench(raw: unknown): NodeSelfBench | null {
  if (!raw || typeof raw !== "object") return null;
  const b = raw as Record<string, unknown>;
  const downMbps = Math.min(n(b.downMbps), 400_000);
  const upMbps = Math.min(n(b.upMbps), 400_000);
  const cap = b.capacity && typeof b.capacity === "object" ? (b.capacity as Record<string, unknown>) : null;
  const rawState = String(b.state ?? "");
  // Nodes older than 2.39.0 send no state: a report is always a finished run.
  const state: NodeSelfBench["state"] =
    rawState === "pending" || rawState === "running" ? rawState : "done";
  const servers = Array.isArray(b.servers)
    ? b.servers.slice(0, 10).map((s) => {
        const o = (s ?? {}) as Record<string, unknown>;
        return {
          name: String(o.name ?? "").slice(0, 32),
          ok: !!o.ok,
          downMbps: Math.min(n(o.downMbps), 400_000),
          ...(o.error ? { error: String(o.error).slice(0, 120) } : {}),
        };
      })
    : undefined;
  return {
    ok: !!b.ok && (downMbps > 0 || upMbps > 0),
    downMbps,
    upMbps,
    linkMbps: n(b.linkMbps),
    iface: String(b.iface ?? "").slice(0, 32),
    measuredAt: n(b.measuredAt) || (state === "done" ? Date.now() : 0),
    error: String(b.error ?? "").slice(0, 300),
    state,
    ...(b.startedAt ? { startedAt: n(b.startedAt) } : {}),
    ...(b.reqId ? { reqId: String(b.reqId).slice(0, 64) } : {}),
    ...(servers ? { servers } : {}),
    ...(cap
      ? {
          capacity: {
            usableMbps: n(cap.usableMbps),
            monthlyTiB: n(cap.monthlyTiB),
            dutyCycle: n(cap.dutyCycle),
            monthlyBytes: n(cap.monthlyBytes),
            concurrentUsers: n(cap.concurrentUsers),
            perUserMbps: n(cap.perUserMbps),
          },
        }
      : {}),
  };
}

/** Combine a new report with the stored one: a "pending"/"running" report
 *  without numbers keeps the last measured result, only updating the state. */
export function mergeSelfBench(
  prev: NodeSelfBench | null | undefined,
  next: NodeSelfBench | null,
): NodeSelfBench | undefined {
  if (!next) return prev ?? undefined;
  if (next.state !== "done" && !next.measuredAt && prev && prev.measuredAt) {
    return { ...prev, state: next.state, startedAt: next.startedAt };
  }
  return next;
}
