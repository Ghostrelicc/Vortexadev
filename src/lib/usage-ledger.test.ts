// Accounting guarantees an operator actually cares about:
//   * usage survives a panel restart (no reset to zero),
//   * usage keeps climbing (no freeze at the last number),
//   * per-node splits add up (600 MB + 400 MB = 1000 MB fleet-wide),
//   * a user counted on two nodes is never double-counted against the panel.
import { describe, expect, it } from "vitest";
import {
  directionalGain,
  mergeCombinedLedger,
  mergeProtoLedger,
  shouldAdoptCumulative,
} from "./usage-ledger";
import {
  accountScopedUsedBytes,
  nodeTotalBytes,
  usageByNode,
  usageByNodeForNames,
  usageTotal,
  type NodeUserTotals,
} from "./node-user-usage-store";

const MB = 1024 * 1024;

describe("usage ledger — restart safety", () => {
  it("adopts the node's cumulative total on a cold panel (nothing recorded yet)", () => {
    expect(shouldAdoptCumulative(0, 1000 * MB)).toBe(true);
  });

  it("never resets a recorded total to zero when a node reports nothing", () => {
    expect(shouldAdoptCumulative(1000 * MB, 0)).toBe(false);
    const kept = mergeCombinedLedger({ ibrahim: 1000 * MB }, { ibrahim: 0 });
    expect(kept.ibrahim).toBe(1000 * MB);
  });

  it("ignores a near-empty ledger from a node that lost its state file", () => {
    // Agent restarted with a wiped state file and reports 1 MB after 1000 MB.
    const kept = mergeCombinedLedger({ ibrahim: 1000 * MB }, { ibrahim: 1 * MB });
    expect(kept.ibrahim).toBe(1000 * MB);
  });

  it("still accepts a bounded downward correction from fixed node accounting", () => {
    // 78 MB over-count corrected down to the real 30 MB.
    const fixed = mergeCombinedLedger({ ibrahim: 78 * MB }, { ibrahim: 30 * MB });
    expect(fixed.ibrahim).toBe(30 * MB);
  });

  it("does not freeze: higher cumulative totals keep being adopted", () => {
    let ledger: Record<string, number> = {};
    for (const mb of [200, 600, 1000, 1400]) {
      ledger = mergeCombinedLedger(ledger, { ibrahim: mb * MB });
    }
    expect(ledger.ibrahim).toBe(1400 * MB);
  });

  it("a repeated identical heartbeat neither doubles nor drops the total", () => {
    const once = mergeCombinedLedger({}, { ibrahim: 1000 * MB });
    const twice = mergeCombinedLedger(once, { ibrahim: 1000 * MB });
    const thrice = mergeCombinedLedger(twice, { ibrahim: 1000 * MB });
    expect(thrice.ibrahim).toBe(1000 * MB);
  });

  it("keeps the per-protocol split (xray up/down bucket) restart-safe too", () => {
    const prev = mergeProtoLedger({}, { ibrahim: { xray: 600 * MB, ssh: 0, zivpn: 0 } });
    // Panel restarts, node re-sends the same cumulative figure.
    const after = mergeProtoLedger(prev, { ibrahim: { xray: 600 * MB, ssh: 0, zivpn: 0 } });
    expect(after.ibrahim.xray).toBe(600 * MB);
    // Node keeps measuring — total climbs, nothing is lost.
    const later = mergeProtoLedger(after, { ibrahim: { xray: 900 * MB, ssh: 0, zivpn: 0 } });
    expect(later.ibrahim.xray).toBe(900 * MB);
  });
});

describe("fleet totals — 600 MB on node A + 400 MB on node B", () => {
  const totals: NodeUserTotals = {
    "node-a": { ibrahim: 600 * MB },
    "node-b": { ibrahim: 400 * MB },
  };

  it("splits the usage per node", () => {
    expect(usageByNode(totals, "ibrahim")).toEqual([
      { nodeId: "node-a", bytes: 600 * MB },
      { nodeId: "node-b", bytes: 400 * MB },
    ]);
  });

  it("adds up to 1000 MB fleet-wide", () => {
    expect(usageTotal(totals, "ibrahim")).toBe(1000 * MB);
  });

  it("reports each node's own combined bytes", () => {
    expect(nodeTotalBytes(totals, "node-a")).toBe(600 * MB);
    expect(nodeTotalBytes(totals, "node-b")).toBe(400 * MB);
  });

  it("takes the larger alias on each node, then sums the nodes", () => {
    const mixed: NodeUserTotals = {
      "node-a": { ibrahim: 200 * MB, "grvpn-ibrahim": 200 * MB },
      "node-b": { "grvpn-ibrahim": 202 * MB },
    };
    expect(usageByNodeForNames(mixed, "ibrahim", "grvpn-ibrahim")).toEqual([
      { nodeId: "node-b", bytes: 202 * MB },
      { nodeId: "node-a", bytes: 200 * MB },
    ]);
  });

  it("survives a panel restart that rehydrates the same ledgers", () => {
    const rehydrated: NodeUserTotals = {
      "node-a": mergeCombinedLedger({}, totals["node-a"]),
      "node-b": mergeCombinedLedger({}, totals["node-b"]),
    };
    expect(usageTotal(rehydrated, "ibrahim")).toBe(1000 * MB);
    // …and a post-restart heartbeat from node B with 500 MB moves it to 1100.
    rehydrated["node-b"] = mergeCombinedLedger(rehydrated["node-b"], { ibrahim: 500 * MB });
    expect(usageTotal(rehydrated, "ibrahim")).toBe(1100 * MB);
  });
});

describe("account UUID identity", () => {
  it("keeps same-name Xray and SSH accounts in separate ledgers", () => {
    const xrayId = "11111111-1111-4111-8111-111111111111";
    const sshId = "22222222-2222-4222-8222-222222222222";
    const totals: NodeUserTotals = {
      "node-a": { [xrayId]: 700 * MB, [sshId]: 30 * MB, ibrahim: 999 * MB },
    };

    expect(accountScopedUsedBytes(0, totals, "vless", "ibrahim", undefined, xrayId)).toBe(700 * MB);
    expect(accountScopedUsedBytes(0, totals, "ssh", "ibrahim", "grvpn-ibrahim", sshId)).toBe(30 * MB);
  });
});

describe("directional accounting — connect / disconnect cycles", () => {
  it("diffs each direction against its own watermark", () => {
    const g = directionalGain({ down: 300 * MB, up: 100 * MB }, { down: 500 * MB, up: 120 * MB });
    expect(g).toEqual({ down: 200 * MB, up: 20 * MB });
  });

  it("a stalled upload never donates its bytes to download", () => {
    // Session dropping: download still trickles, upload has gone quiet.
    const g = directionalGain({ down: 300 * MB, up: 100 * MB }, { down: 310 * MB, up: 100 * MB });
    expect(g.up).toBe(0);
    expect(g.down).toBe(10 * MB);
  });

  it("keeps both directions monotonic across a connect → traffic → disconnect cycle", () => {
    let down = 0;
    let up = 0;
    let watermark: { down: number; up: number } | undefined;
    const beats = [
      { down: 40 * MB, up: 9 * MB },   // connected, asymmetric traffic
      { down: 90 * MB, up: 14 * MB },
      { down: 90 * MB, up: 14 * MB },  // disconnect: counters stop advancing
      { down: 90 * MB, up: 14 * MB },  // idle beats keep repeating the at-rest value
    ];
    for (const beat of beats) {
      const g = directionalGain(watermark, beat);
      expect(g.down).toBeGreaterThanOrEqual(0);
      expect(g.up).toBeGreaterThanOrEqual(0);
      down += g.down;
      up += g.up;
      watermark = beat;
    }
    expect(down).toBe(90 * MB);
    expect(up).toBe(14 * MB);
  });

  it("a counter reset credits nothing and only re-baselines", () => {
    // Agent restarted: the node's cumulative counter fell back to 2 MB.
    const g = directionalGain({ down: 90 * MB, up: 14 * MB }, { down: 2 * MB, up: 0 });
    expect(g).toEqual({ down: 0, up: 0 });
    // …and the very next beat diffs against the NEW baseline, so real traffic
    // after the restart is credited exactly once.
    expect(directionalGain({ down: 2 * MB, up: 0 }, { down: 12 * MB, up: 1 * MB }))
      .toEqual({ down: 10 * MB, up: 1 * MB });
  });
});
