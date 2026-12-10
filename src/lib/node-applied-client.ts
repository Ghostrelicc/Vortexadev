// Single client-side read path for "accounts CONFIRMED pushed to this node".
//
// Every surface (node cards, node detail page, fleet overview, account page)
// must read the same number, from the server-durable store — never from the
// per-browser localStorage push status, which is the bug this replaces.

import { useQuery } from "@tanstack/react-query";

import { useMemo } from "react";

import { useNodes } from "@/lib/nodes-store";
import { getNodeAppliedReport, type AppliedNodeReport } from "@/lib/node-applied.functions";
import { accountDelivery } from "@/lib/node-delivery";
import { req } from "@/lib/api";
import { mergeAppliedReports } from "@/lib/node-applied-reports";

export type { AppliedNodeReport };

export const NODE_APPLIED_QUERY_KEY = ["node-applied-report"] as const;

export interface AppliedFleet {
  byNode: Map<string, AppliedNodeReport>;
  fleetPushed: number;
}

const EMPTY: AppliedFleet = { byNode: new Map(), fleetPushed: 0 };

/** Confirmed-applied state for the whole fleet. Refetches on a short interval
 *  so a push made in another tab/admin session shows up here too. */
export function useAppliedFleet(): AppliedFleet & { isLoading: boolean; refetch: () => void } {
  const q = useQuery({
    queryKey: NODE_APPLIED_QUERY_KEY,
    queryFn: async () => {
      const [web, installed] = await Promise.allSettled([
        getNodeAppliedReport(),
        req<{ nodes: AppliedNodeReport[]; fleetPushed: number }>("/nodes/applied-report"),
      ]);
      if (web.status === "rejected" && installed.status === "rejected") throw web.reason;
      const reports = mergeAppliedReports(
        web.status === "fulfilled" ? web.value.nodes : [],
        installed.status === "fulfilled" && Array.isArray(installed.value?.nodes) ? installed.value.nodes : [],
      );
      return {
        byNode: new Map(reports.map((n) => [n.nodeId, n])),
        fleetPushed: reports.reduce((sum, n) => sum + n.pushed, 0),
      } satisfies AppliedFleet;
    },
    refetchInterval: 20_000,
    staleTime: 5_000,
  });
  // Registry aliases resolve the same physical node, without treating a mere
  // check-in timestamp as proof that its account configuration was applied.
  const nodes = useNodes();
  const byNode = useMemo(() => {
    // A cached copy restored from disk can carry `byNode` as a plain object
    // (JSON turns a Map into {}), and `new Map({})` throws "object is not
    // iterable" — the Nodes page crash. Only trust a real Map.
    const raw = q.data?.byNode as unknown;
    const src = raw instanceof Map ? (raw as Map<string, AppliedNodeReport>) : EMPTY.byNode;
    const out = new Map(src);
    for (const node of nodes) {
      const reports = [src.get(node.id), node.uuid ? src.get(node.uuid) : undefined]
        .filter((report): report is AppliedNodeReport => Boolean(report))
        .sort((a, b) => b.confirmedAt - a.confirmedAt);
      const report = reports[0];
      if (!report) continue;
      out.set(node.id, report);
      if (node.uuid) out.set(node.uuid, report);
    }
    return out;
  }, [q.data, nodes]);
  return {
    byNode,
    fleetPushed: Number(q.data?.fleetPushed) || 0,
    isLoading: q.isLoading,
    refetch: () => void q.refetch(),
  };
}

/** Is this account confirmed live on this node? Matches on account id/uuid
 *  first (stable) and falls back to the username, because older confirmed rows
 *  were written before account ids were recorded. */
export function isAccountPushedToNode(
  report: AppliedNodeReport | undefined,
  account: { id?: string; uuid?: string; accountUuid?: string; username?: string; protocol?: string },
): boolean {
  return accountDelivery(report, account) === "pushed";
}

/** Usernames this node is serving, from the confirmed set or the acknowledged
 *  mirror — the same rule {@link isAccountPushedToNode} applies per account. */
export function deliveredUsernames(report: AppliedNodeReport | undefined): Set<string> {
  const out = new Set<string>();
  if (!report) return out;
  if (report.confirmedAt) {
    for (const list of [report.users.xray, report.users.ssh, report.users.zivpn])
      for (const n of list) out.add(n);
  }
  const m = report.mirrored;
  if (m && m.ackedAt > 0) {
    for (const list of [m.users.xray, m.users.ssh, m.users.zivpn]) for (const n of list) out.add(n);
  }
  return out;
}

/** How many account slots this node is serving (per-plane, like the cards). */
export function deliveredCount(report: AppliedNodeReport | undefined): number {
  if (!report) return 0;
  const m = report.mirrored;
  const mirroredCount =
    m && m.ackedAt > 0
      ? new Set(m.users.xray).size + new Set(m.users.ssh).size + new Set(m.users.zivpn).size
      : 0;
  return Math.max(report.pushed ?? 0, mirroredCount);
}

/** Node ids where the account is confirmed live. */
export function pushedNodesForAccount(
  fleet: AppliedFleet,
  account: { id?: string; uuid?: string; username?: string },
): string[] {
  const out: string[] = [];
  for (const [nodeId, report] of fleet.byNode) {
    if (isAccountPushedToNode(report, account)) out.push(nodeId);
  }
  return out;
}
