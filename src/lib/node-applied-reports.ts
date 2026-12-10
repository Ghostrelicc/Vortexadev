import type { AppliedNodeReport } from "@/lib/node-applied.functions";

/** Preserve the newest actual confirmation across web and installed-panel reports. */
export function mergeAppliedReports(...sources: readonly AppliedNodeReport[][]): AppliedNodeReport[] {
  const byNode = new Map<string, AppliedNodeReport>();
  const confirmedAt = (report: AppliedNodeReport) => Math.max(report.confirmedAt, report.mirrored?.ackedAt ?? 0);
  for (const source of sources) for (const report of source) {
    const previous = byNode.get(report.nodeId);
    if (!previous || confirmedAt(report) > confirmedAt(previous)) byNode.set(report.nodeId, report);
  }
  return [...byNode.values()];
}

export function deliveryPendingLabel(report: AppliedNodeReport | undefined): string {
  if (!report) return "confirmation unavailable";
  if (Math.max(report.confirmedAt, report.mirrored?.ackedAt ?? 0) > 0) return "awaiting delivery";
  return report.mirrored || report.last ? "awaiting node confirmation" : "not pushed yet";
}