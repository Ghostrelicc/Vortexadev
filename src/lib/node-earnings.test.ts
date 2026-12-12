import { describe, expect, it } from "vitest";
import { earningsAssignment, retainEarningsHistory, monthNicUsage, invoiceFunding, invoiceNodeResolver } from "./node-earnings";

import type { Account, Invoice } from "./api";

const nodes = [{ id: "node-a", uuid: "uuid-a" }, { id: "node-b" }];
describe("node earnings assignment", () => {
  it("credits an exclusive customer to its assigned node", () => {
    expect(earningsAssignment({ restricted: true, nodes: ["node-a"] }, nodes)).toEqual({ kind: "node", nodeIds: ["node-a"] });
  });
  it("places customers on two nodes in the shared bucket", () => {
    expect(earningsAssignment({ restricted: true, nodes: ["node-a", "node-b"] }, nodes).kind).toBe("shared");
  });
  it("keeps a moved customer shared even after five minutes or a month", () => {
    const previous = { restricted: true, nodes: ["node-a"] };
    const next = { restricted: true, nodes: ["node-b"] };
    const earningsNodeHistory = retainEarningsHistory(previous, next);
    expect(earningsAssignment({ ...next, earningsNodeHistory }, nodes).kind).toBe("shared");
    expect(retainEarningsHistory({ ...next, earningsNodeHistory }, next)).toEqual(["node-a", "node-b"]);
  });
  it("does not count node aliases as different nodes", () => {
    expect(earningsAssignment({ nodes: ["uuid-a"], earningsNodeHistory: ["node-a"] }, nodes)).toEqual({ kind: "node", nodeIds: ["node-a"] });
  });
  it("never credits an unassigned customer to the master", () => {
    expect(earningsAssignment({ restricted: true, nodes: [] }, nodes).kind).toBe("unassigned");
  });
  it("uses this calendar month only and clamps the remaining allowance", () => {
    const rows = [{ t: "2026-10-31T23:00:00Z", nicRxBytes: 900, nicTxBytes: 100 }, { t: "2026-11-01T00:00:00Z", nicRxBytes: 200, nicTxBytes: 300 }];
    expect(monthNicUsage(rows, 1, new Date("2026-11-08T09:58:00Z"))).toEqual({ used: 500, limit: 1024 ** 3, remaining: 1024 ** 3 - 500 });
    expect(monthNicUsage([{ t: "2026-11-01T00:00:00Z", nicRxBytes: 2 * 1024 ** 3 }], 1, new Date("2026-11-08" )).remaining).toBe(0);
    expect(monthNicUsage(rows, 0, new Date("2026-11-08")).remaining).toBeNull();
  });
});

describe("purchase attribution", () => {
  const invoice = (id: string, data: Partial<Invoice> = {}): Invoice => ({
    id, telegramId: "42", planId: "plan-a", method: "topup", amountCents: 1500, ...data,
  } as Invoice);
  const account = (paymentOrderId: string, planNodeIds: string[]): Account => ({
    paymentOrderId, planNodeIds, telegramId: "42", planId: "plan-a",
  } as Account);

  it("keeps the same customer's separate orders on their own nodes", () => {
    const resolve = invoiceNodeResolver([account("one", ["uuid-a"]), account("two", ["node-b"])],
      nodes, (row) => ({ nodes: row.planNodeIds }));
    expect(resolve(invoice("one"))).toEqual({ kind: "node", nodeIds: ["node-a"] });
    expect(resolve(invoice("two"))).toEqual({ kind: "node", nodeIds: ["node-b"] });
  });

  it("retains multihost attribution without accounts and keeps moved purchases shared", () => {
    const resolve = invoiceNodeResolver([account("moved", ["node-b"])], nodes, (row) => ({ nodes: row.planNodeIds }));
    expect(resolve(invoice("deleted", { deliveryNodeIds: ["node-a", "node-b"] }))).toEqual({
      kind: "shared", nodeIds: ["node-a", "node-b"],
    });
    expect(resolve(invoice("moved", { deliveryNodeIds: ["uuid-a"] })).kind).toBe("shared");
  });

  it("separates paid and gifted top-up funding", () => {
    expect(invoiceFunding(invoice("paid"))).toMatchObject({ paidTopupCents: 1500, cashCents: 0, giftedTopupCents: 0 });
    expect(invoiceFunding(invoice("gifted", { method: "gift" }))).toMatchObject({ paidTopupCents: 0, cashCents: 0, giftedTopupCents: 1500 });
  });
});
