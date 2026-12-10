// Regression tests for the SSH usage → time-series crediting path.
//
// Bug: after a node "Update"/reinstall the node-side raw counter file is
// recreated, so the panel sees "no known raw baseline" for a user that already
// has SSH history. The old code credited 0 in that case: the cumulative ledger
// (what the "Total" card reads) stayed right while userSeries got nothing, so
// the Hour / Today / Week / Month cards read 0 B forever.

import { describe, expect, it } from "vitest";
import { ingestSshUsage, readUserSeries } from "@/routes/api/public/node-heartbeat";
import { kvPut } from "@/lib/panel-store.server";

// The panel store is durable (sqlite), so every run uses fresh ids.
const RUN = Math.random().toString(36).slice(2, 8);
const node = (s: string) => `tst-${RUN}-${s}`;
const user = (s: string) => `tst_${RUN}_${s}`;

function seriesTotal(u: string): number {
  const s = readUserSeries()[u];
  if (!s) return 0;
  return Object.values(s.h ?? {}).reduce(
    (a, v) => a + (Number(v?.[0]) || 0) + (Number(v?.[1]) || 0),
    0,
  );
}

/** What a node rebuild + lost raw counter file does to the panel's baseline. */
function wipeRawBaseline(nodeId: string) {
  (globalThis as unknown as { __nodeSshRaw?: Map<string, unknown> }).__nodeSshRaw?.delete(nodeId);
  kvPut(`sshRaw.v1.${nodeId}`, null);
}

describe("ingestSshUsage → accrueSeries", () => {
  it("credits the very first report for a brand-new user", () => {
    const u = user("first");
    const r = ingestSshUsage(node("a"), { [u]: { down: 1000, up: 200 } });
    expect(r.credited).toBe(1200);
    expect(seriesTotal(u)).toBe(1200);
  });

  it("credits only the delta on a normal incremental report", () => {
    const u = user("incr");
    ingestSshUsage(node("b"), { [u]: { down: 1000, up: 200 } });
    const r = ingestSshUsage(node("b"), { [u]: { down: 1500, up: 300 } });
    expect(r.credited).toBe(600);
    expect(seriesTotal(u)).toBe(1800);
  });

  it("credits a baseline reset that happens after prior history exists", () => {
    const u = user("reset");
    const n = node("c");
    ingestSshUsage(n, { [u]: { down: 5000, up: 1000 } });
    expect(seriesTotal(u)).toBe(6000);
    wipeRawBaseline(n);
    const r = ingestSshUsage(n, { [u]: { down: 400, up: 100 } });
    expect(r.credited).toBe(500);
    // The new traffic must reach the SERIES, not only the cumulative ledger.
    expect(seriesTotal(u)).toBe(6500);
  });
});

it("keeps undirected master bytes in the period series without a fake split", async () => {
  const { accrueSeries } = await import("@/lib/heartbeat/usage-hourly.server");
  const u = user("master_unsplit");
  accrueSeries({ [u]: 2400 }, {}, {}, node("master"));
  const s = readUserSeries()[u];
  expect(s).toBeTruthy();
  const total = Object.values(s.h ?? {}).reduce(
    (sum, bucket) => sum + (Number(bucket?.[0]) || 0) + (Number(bucket?.[1]) || 0) + (Number(bucket?.[2]) || 0),
    0,
  );
  expect(total).toBe(2400);
  const first = Object.values(s.h ?? {})[0];
  expect(first?.[0]).toBe(0);
  expect(first?.[1]).toBe(0);
  expect(first?.[2]).toBe(2400);
});
