// Usage may read HIGH, never LOW.
//
// A lagging or partial heartbeat snapshot used to make a user's total drop on
// one screen while another screen still showed the higher figure. The store
// now holds a high-water mark per (node, user); only an explicit reset (an
// exact zero) is allowed to bring a figure down.
import { describe, expect, it } from "vitest";
import { __ratchetForTest as ratchet, type NodeUserTotals } from "./node-user-usage-store";

const MB = 1024 * 1024;

describe("per-node user totals never go backwards", () => {
  const prev: NodeUserTotals = { "local-01": { ibrahim: 300 * MB, sara: 120 * MB } };

  it("holds the high-water mark when a beat reports less", () => {
    const out = ratchet(prev, { "local-01": { ibrahim: 90 * MB, sara: 120 * MB } });
    expect(out["local-01"]!.ibrahim).toBe(300 * MB);
  });

  it("keeps a user that is missing from this snapshot", () => {
    const out = ratchet(prev, { "local-01": { sara: 130 * MB } });
    expect(out["local-01"]!.ibrahim).toBe(300 * MB);
    expect(out["local-01"]!.sara).toBe(130 * MB);
  });

  it("keeps a node that is missing from this snapshot", () => {
    const out = ratchet(prev, {});
    expect(out["local-01"]!.ibrahim).toBe(300 * MB);
  });

  it("accepts growth", () => {
    const out = ratchet(prev, { "local-01": { ibrahim: 400 * MB, sara: 120 * MB } });
    expect(out["local-01"]!.ibrahim).toBe(400 * MB);
  });

  it("accepts an explicit reset to zero", () => {
    const out = ratchet(prev, { "local-01": { ibrahim: 0, sara: 120 * MB } });
    expect(out["local-01"]!.ibrahim).toBe(0);
  });
});

describe("per-plane split never goes backwards", () => {
  it("holds each plane's high-water mark and accepts a reset to zero", async () => {
    const { __ratchetProtoForTest: r } = await import("./node-user-usage-store");
    const prev = { n1: { u: { xray: 100, ssh: 50, zivpn: 0 } } };
    const out = r(prev, { n1: { u: { xray: 40, ssh: 70, zivpn: 0 } } });
    expect(out.n1!.u).toEqual({ xray: 100, ssh: 70, zivpn: 0 });
    expect(r(prev, { n1: { u: { xray: 0, ssh: 50, zivpn: 0 } } }).n1!.u!.xray).toBe(0);
    expect(r(prev, {}).n1!.u!.xray).toBe(100);
  });
});
