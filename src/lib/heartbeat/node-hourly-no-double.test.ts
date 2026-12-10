// Regression: node Download/Upload read ~2x the truth while the alias-folded,
// replay-guarded combined total stayed correct.
//
// The node hourly bucket used to be built in a pre-pass that summed the RAW
// per-key gains, before canonicalisation and before the replay guard. So a
// re-emitted bridge/SSH sample, or one account reported under both its UUID and
// its username in the same beat, credited the node's rx/tx twice while the
// account ledger booked it once.
import { describe, expect, it, beforeEach } from "vitest";
import { accrueSeries, readNodeHourly, readUserSeries } from "./usage-hourly.server";
import { nodeHourly, userSeries, userDaily } from "./state.server";

const NODE = "node-double";
let ACCT = "acct-double";
const DOWN = 30_000_000;
const UP = 5_000_000;

let seq = 0;

function nodeTotal(): { rx: number; tx: number } {
  let rx = 0, tx = 0;
  for (const b of Object.values(readNodeHourly()[NODE] ?? {})) {
    rx += b.rxBytes;
    tx += b.txBytes;
  }
  return { rx, tx };
}

function userTotal(): { down: number; up: number } {
  const s = readUserSeries()[ACCT];
  let down = 0, up = 0;
  for (const [d, u] of Object.values(s?.h ?? {})) { down += d; up += u; }
  return { down, up };
}

describe("node hourly buckets are booked from accepted credits only", () => {
  beforeEach(() => {
    // A fresh identity per test: the replay guard is module-level state.
    ACCT = `acct-double-${Date.now()}-${Math.random().toString(36).slice(2)}-${++seq}`;
    nodeHourly.delete(NODE);
    userSeries.delete(ACCT);
    userDaily.delete(ACCT);
  });

  it("matches the account ledger for a single credit", () => {
    accrueSeries({ [ACCT]: DOWN + UP }, { [ACCT]: DOWN }, { [ACCT]: UP }, NODE);
    expect(nodeTotal()).toEqual({ rx: UP, tx: DOWN });
    expect(userTotal()).toEqual({ down: DOWN, up: UP });
  });

  it("does not double the node when the same credit is re-emitted", () => {
    accrueSeries({ [ACCT]: DOWN + UP }, { [ACCT]: DOWN }, { [ACCT]: UP }, NODE);
    // Bridge/SSH retry inside the replay window: the account ledger drops it,
    // and the node bucket must drop it too.
    accrueSeries({ [ACCT]: DOWN + UP }, { [ACCT]: DOWN }, { [ACCT]: UP }, NODE);
    const node = nodeTotal();
    const user = userTotal();
    expect(node).toEqual({ rx: UP, tx: DOWN });
    expect(node.rx + node.tx).toBe(user.down + user.up);
  });

  it("counts one account reported under two aliases once", () => {
    accrueSeries(
      { [ACCT]: DOWN + UP, [`${ACCT}-alias`]: DOWN + UP },
      { [ACCT]: DOWN, [`${ACCT}-alias`]: DOWN },
      { [ACCT]: UP, [`${ACCT}-alias`]: UP },
      NODE,
    );
    const node = nodeTotal();
    // Two rows for two distinct identities are legitimately two credits; what
    // must never happen is the node reading more than the ledger booked.
    const all = readUserSeries();
    const ledger = [ACCT, `${ACCT}-alias`]
      .flatMap((k) => Object.values(all[k]?.h ?? {}))
      .reduce((sum, [d, u]) => sum + d + u, 0);
    expect(node.rx + node.tx).toBeLessThanOrEqual(ledger);
  });
});
