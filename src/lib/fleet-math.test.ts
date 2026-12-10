import { describe, expect, it } from "vitest";
import { computeFleetCapacity, computeQuotaReport, fleetUsageByUser } from "./fleet-math";

const node = (
  id: string,
  over: Partial<Parameters<typeof computeFleetCapacity>[0][number]> = {},
) => ({
  id,
  tag: id,
  status: "enabled" as const,
  lastSeenAt: Date.now(),
  installedAt: 1,
  ...over,
});

describe("fleet capacity", () => {
  it("counts only benchmarked, enabled nodes", () => {
    const cap = computeFleetCapacity(
      [node("a"), node("b"), node("c", { status: "disabled" })],
      {
        a: { ok: true, downMbps: 400, upMbps: 300, capacity: { usableMbps: 300 } },
        c: { ok: true, downMbps: 900, upMbps: 900, capacity: { usableMbps: 900 } },
      },
      { perUserMbps: 3, oversubscription: 20 },
    );
    expect(cap.usableMbps).toBe(300);
    expect(cap.countedNodes).toBe(1);
    expect(cap.sellableUsers).toBe(2000);
    expect(cap.contributions.find((c) => c.nodeId === "b")?.reason).toBe("unmeasured");
    expect(cap.contributions.find((c) => c.nodeId === "c")?.reason).toBe("disabled");
  });
});

describe("quota", () => {
  const GIB = 1024 ** 3;
  const future = new Date(Date.now() + 86_400_000).toISOString();

  it("sums usage across nodes", () => {
    expect(fleetUsageByUser({ n1: { bob: 600 }, n2: { bob: 400, ann: 5 } })).toEqual({
      bob: 1000,
      ann: 5,
    });
  });

  it("flags exhausted, warning and expired accounts", () => {
    const rep = computeQuotaReport(
      [
        { id: "1", username: "bob", quotaGb: 1, expiresAt: future },
        { id: "2", username: "ann", quotaGb: 10, expiresAt: future },
        {
          id: "3",
          username: "old",
          quotaGb: 10,
          expiresAt: new Date(Date.now() - 1000).toISOString(),
        },
      ],
      { bob: 2 * GIB, ann: 9.5 * GIB, old: 0 },
    );
    expect(rep.exhausted).toEqual(["bob"]);
    expect(rep.warning).toEqual(["ann"]);
    expect(rep.expired).toEqual(["old"]);
    expect(rep.rows.find((r) => r.user === "bob")?.enforce).toBe(true);
  });

  it("falls back to the panel figure only when the ledger has never seen the account", () => {
    const rep = computeQuotaReport(
      [{ id: "1", username: "bob", quotaGb: 0, usedBytes: 500, expiresAt: future }],
      {},
    );
    expect(rep.rows[0].usedBytes).toBe(500);
    expect(rep.rows[0].state).toBe("ok");
  });

  it("lets a reset ledger override a stale panel figure", () => {
    const rep = computeQuotaReport(
      [{ id: "1", username: "bob", quotaGb: 1, usedBytes: 5 * GIB, expiresAt: future }],
      { "1": 0, bob: 0 },
    );
    expect(rep.rows[0].usedBytes).toBe(0);
    expect(rep.rows[0].state).toBe("ok");
    expect(rep.rows[0].enforce).toBe(false);
  });
});

describe("fleetUsageByUser aliases", () => {
  const accounts = [{ id: "uuid-1", username: "bob", loginUsername: "grvpn-bob" }];
  it("folds alias keys on one node with max, not sum", () => {
    const out = fleetUsageByUser({ n1: { "uuid-1": 900, bob: 900, "grvpn-bob": 100 } }, accounts);
    expect(out["bob"]).toBe(900);
    expect(out["uuid-1"]).toBe(900);
    expect(out["grvpn-bob"]).toBe(900);
  });
  it("still adds independent nodes", () => {
    const out = fleetUsageByUser({ n1: { "uuid-1": 200 }, n2: { bob: 300 } }, accounts);
    expect(out["bob"]).toBe(500);
  });
});
