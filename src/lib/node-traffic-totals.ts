// Per-node VPN traffic totals — a DERIVED view of the one authoritative source.
//
// There is exactly one accounting owner for VPN bytes: the cumulative per-user
// ledger the panel builds from the agents' cumulative counters
// (feed.userTotals / userTotalsByProto, see heartbeat/usage-ledger.server.ts).
// A node's total is the alias-folded sum of that ledger for the node, plus the
// usage of users that were deleted on it.
//
// This module used to keep a SECOND accumulation: it summed the node's hourly
// buckets and reported `max(ledger, buckets)`, over raw ledger keys and without
// folding the aliases one account can be reported under (account UUID from
// Xray, Linux login from the SSH reporter, panel username from legacy agents).
// Summing those aliases counted the same bytes once per alias — the "user
// overview 10.83 MB, node 21.65 MB" report — and the max() picked whichever of
// two views of one number happened to be larger. Both are gone; the hourly
// buckets are history/derivation only and are never used as a node total.

import { useMemo } from "react";
import { nodeTotalBytes, useNodeUserTotals, type NodeUserTotals } from "./node-user-usage-store";

export type NodeTrafficTotals = Record<string, number>;

export type TrafficAccount = { id?: string; username?: string; loginUsername?: string };

/** nodeId -> total VPN bytes (download + upload) measured for that node.
 *
 *  `accounts` is required for correct identity folding: without it a node that
 *  reports one account under both its UUID and its login name would be counted
 *  twice. Pass the account list the surface already loads. */
export function nodeTrafficTotals(
  totals: NodeUserTotals,
  accounts: TrafficAccount[] | null | undefined,
): NodeTrafficTotals {
  const out: NodeTrafficTotals = {};
  for (const nodeId of Object.keys(totals ?? {})) {
    out[nodeId] = nodeTotalBytes(totals, nodeId, accounts ?? []);
  }
  return out;
}

export function useNodeTrafficTotals(accounts: TrafficAccount[] | null | undefined): NodeTrafficTotals {
  const totals = useNodeUserTotals();
  return useMemo(() => nodeTrafficTotals(totals, accounts), [totals, accounts]);
}
