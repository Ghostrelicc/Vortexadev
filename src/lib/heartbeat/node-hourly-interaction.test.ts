// Integration regression for the "node daily → all-time reads ~2x" bug.
//
// The node hourly bucket has two writers on every accepted beat:
//   • accrueSeries()  — books the per-user cumulative gain (rx/tx + split).
//   • accrueNodeHourly() — books the node's transport rxBytes/txBytes delta.
//
// accrueNodeHourly MUST skip the VPN rx/tx booking whenever the beat carries
// a per-account breakdown (userTotalsByProto / userDelta), because those same
// bytes are already booked by accrueSeries. The unit test in
// node-hourly-no-double.test.ts only covers accrueSeries in isolation; this
// test exercises the two writers together the way processBeat does.
import { describe, expect, it, beforeEach } from "vitest";
import { accrueNodeHourly, accrueSeries, readNodeHourly } from "./usage-hourly.server";
import { applyCumulativeUserTotals } from "./usage-ledger.server";
import { nodeHourly, nodeLastCounters, userTotals, userTotalsByProto } from "./state.server";
import type { Beat } from "./types";

const NODE = "node-interact";
const ACCT = "acct-interact";

function beat(
  rx: number,
  tx: number,
  proto: Record<string, { xray?: number; ssh?: number; zivpn?: number }>,
  directional?: Record<string, { down?: number; up?: number }>,
): Beat {
  return { nodeId: NODE, rxBytes: rx, txBytes: tx, userTotalsByProto: proto, userTotalsDirectional: directional };
}

/** Mirror of processBeat's accrual tail: cumulative gain → accrueSeries, then
 *  finalizeBeat's accrueNodeHourly on the same body. */
function accrueBoth(body: Beat) {
  const cumulative = applyCumulativeUserTotals(body.nodeId!, body.userTotalsByProto, body.userTotalsDirectional);
  let seriesDelta: Record<string, number> = {};
  let seriesDown: Record<string, number> = {};
  let seriesUp: Record<string, number> = {};
  if (cumulative) {
    seriesDelta = cumulative.gained;
    for (const [user, total] of Object.entries(seriesDelta)) {
      const d = cumulative.gainedDown[user] ?? 0;
      const u = cumulative.gainedUp[user] ?? 0;
      if (d + u > 0) {
        seriesDown[user] = d;
        seriesUp[user] = u;
      }
    }
  }
  accrueSeries(seriesDelta, seriesDown, seriesUp, body.nodeId);
  accrueNodeHourly(body.nodeId!, body);
}

function nodeVpnTotal(): number {
  const rows = readNodeHourly()[NODE] ?? [];
  let sum = 0;
  for (const b of rows) {
    // Read-side rule from sumUsageRange: split fields win when non-zero,
    // else undirected, else raw rx/tx. Reproduce that so the test reflects
    // what the node's period grid actually displays.
    const sRx = (b.xrayRxBytes ?? 0) + (b.sshRxBytes ?? 0) + (b.zivpnRxBytes ?? 0);
    const sTx = (b.xrayTxBytes ?? 0) + (b.sshTxBytes ?? 0) + (b.zivpnTxBytes ?? 0);
    if (sRx + sTx > 0) sum += sRx + sTx;
    else if ((Number(b.undirectedBytes) || 0) > 0) sum += Number(b.undirectedBytes) || 0;
    else sum += (b.rxBytes ?? 0) + (b.txBytes ?? 0);
  }
  return sum;
}

describe("accrueSeries + accrueNodeHourly do not double-book a beat", () => {
  beforeEach(() => {
    nodeHourly.delete(NODE);
    nodeLastCounters.delete(NODE);
    userTotals.delete(NODE);
    userTotalsByProto.delete(NODE);
  });

  it("books the per-user gain once even when node transport counters also moved", () => {
    // Beat 1: establish baselines (accrueNodeHourly returns early, cumulative
    // gain is 0). No bytes credited yet.
    accrueBoth(beat(0, 0, { [ACCT]: { xray: 0 } }, { [ACCT]: { down: 0, up: 0 } }));

    // Beat 2: the node moved 30 MB down + 5 MB up of Xray traffic. The node's
    // transport rxBytes/txBytes ALSO advanced by the same 35 MB. Without the
    // nicOnly guard, accrueNodeHourly would book 35 MB a second time.
    accrueBoth(
      beat(5_000_000, 30_000_000, { [ACCT]: { xray: 35_000_000 } }, { [ACCT]: { down: 30_000_000, up: 5_000_000 } }),
    );

    // The displayed node VPN total must equal the per-user gain, not 2× it.
    expect(nodeVpnTotal()).toBe(35_000_000);
  });

  it("books node transport counters once when no per-account breakdown is present", () => {
    // Legacy beat: no userTotalsByProto, no userDelta. accrueSeries books
    // nothing; accrueNodeHourly is the only writer (nicOnly = false). A zero
    // previous counter is "no baseline", so the first beat must carry a
    // non-zero counter to establish one (mirrors a real node's first beat).
    accrueBoth(beat(1_000, 1_000, {}));
    accrueBoth(beat(5_000_000 + 1_000, 30_000_000 + 1_000, {}));
    // rx delta = 5MB (up), tx delta = 30MB (down) → 35 MB, booked exactly once.
    expect(nodeVpnTotal()).toBe(35_000_000);
  });
});
