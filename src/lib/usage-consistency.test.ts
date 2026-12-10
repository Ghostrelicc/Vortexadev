// Cross-surface drift guard.
//
// The dashboard, the node page and the account page must be thin views over
// the SAME ledger. These assertions fail the build if their scopes ever stop
// nesting: fleet total ⊇ sum of every node's total ⊇ an account's total on
// that node. That is exactly the kind of mismatch that previously only showed
// up as one screenshot disagreeing with another.
import { describe, expect, it } from "vitest";
import {
  fleetUsedBytes,
  nodeTotalBytes,
  usageByNode,
  usageTotal,
  type NodeUserTotals,
} from "./node-user-usage-store";

const MB = 1024 * 1024;

const totals: NodeUserTotals = {
  "local-01": { ibrahim: 300 * MB, sara: 120 * MB },
  "edge-02": { ibrahim: 200 * MB },
};

const accounts = [
  { username: "ibrahim", usedBytes: 0 },
  { username: "sara", usedBytes: 0 },
];

describe("usage scopes nest (dashboard ⊇ node ⊇ account)", () => {
  it("fleet all-time equals the sum of every node's all-time total", () => {
    const perNode = Object.keys(totals).reduce((s, id) => s + nodeTotalBytes(totals, id), 0);
    expect(fleetUsedBytes(accounts, totals)).toBe(perNode);
    expect(perNode).toBe(620 * MB);
  });

  it("fleet all-time is never a multiple of itself (no double accrual)", () => {
    const fleet = fleetUsedBytes(accounts, totals);
    const accountsSum = accounts.reduce((s, a) => s + usageTotal(totals, a.username), 0);
    expect(fleet).toBe(accountsSum);
  });

  it("an account's total is contained in its nodes' totals", () => {
    for (const row of usageByNode(totals, "ibrahim")) {
      expect(row.bytes).toBeLessThanOrEqual(nodeTotalBytes(totals, row.nodeId));
    }
    expect(usageTotal(totals, "ibrahim")).toBeLessThanOrEqual(fleetUsedBytes(accounts, totals));
  });
});
