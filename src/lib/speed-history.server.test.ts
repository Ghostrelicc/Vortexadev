import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/panel-store.server", () => ({ kvGet: () => null, kvPut: () => true }));

import { foldBucket, readSpeedSeries, recordSpeedSample, toBps } from "@/lib/speed-history.server";

describe("server speed history", () => {
  it("folds samples in one minute into a single average/peak bucket", () => {
    const list = foldBucket([], 60_000, 10, { down: 100, up: 10, online: 2, ips: 1, at: 60_000 });
    foldBucket(list, 60_000, 10, { down: 300, up: 30, online: 4, ips: 3, at: 90_000 });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ down: 200, up: 20, online: 3, peakDown: 300, peakOnline: 4, peakIps: 3, n: 2 });
  });

  it("keeps recording per node without any browser", () => {
    recordSpeedSample("sg-sin-01", 8_000, 800, 5, 2, 1_000_000);
    recordSpeedSample("sg-sin-01", 16_000, 1_600, 7, 3, 1_000_000 + 61_000);
    const rows = readSpeedSeries("sg-sin-01");
    expect(rows.length).toBe(2);
    expect(rows.at(-1)?.peakOnline).toBe(7);
  });

  it("converts node bytes/s to bits/s and drops bad deltas", () => {
    expect(toBps(1000)).toBe(8000);
    expect(toBps(1e12)).toBe(0);
    expect(toBps(-5)).toBe(0);
  });
});

describe("server speed history replies stay small", () => {
  it("daily view returns at most 288 five-minute points", async () => {
    const { readSpeedView, recordSpeedSample: rec } = await import("@/lib/speed-history.server");
    const now = 10 * 24 * 3_600_000;
    for (let t = now - 24 * 3_600_000; t < now; t += 10_000) rec("load-test", 1000, 100, 1, 1, t);
    const rows = readSpeedView("load-test", "daily", now);
    expect(rows.length).toBeLessThanOrEqual(289);
    expect(rows.length).toBeGreaterThan(200);
  });
});

describe("browser copy of the speed history", () => {
  it("asks only for newer rows and merges them over the open bucket", async () => {
    const { readSpeedSince, recordSpeedSample: rec } = await import("@/lib/speed-history.server");
    rec("delta-node", 800, 80, 1, 1, 5_000_000);
    rec("delta-node", 800, 80, 1, 1, 5_000_000 + 60_000);
    rec("delta-node", 800, 80, 1, 1, 5_000_000 + 120_000);
    const last = Math.floor((5_000_000 + 60_000) / 60_000) * 60_000;
    expect(readSpeedSince("delta-node", last)).toHaveLength(2);
  });

  it("replaces cached rows from the first fresh row and folds old minutes into hours", async () => {
    const { mergeSpeedRows, compactSpeedCache } = await import("@/lib/speed-history-store");
    const b = (ts: number, down = 1) => ({ ts, down, up: 0, peakDown: down, peakUp: 0, n: 1 });
    const merged = mergeSpeedRows([b(0), b(60_000, 1)], [b(60_000, 5), b(120_000)]);
    expect(merged.map((r) => r.down)).toEqual([1, 5, 1]);
    const now = 100 * 3_600_000;
    const old = [b(10 * 3_600_000), b(10 * 3_600_000 + 60_000, 3)];
    const compact = compactSpeedCache(old, now);
    expect(compact).toHaveLength(1);
    expect(compact[0]).toMatchObject({ down: 2, peakDown: 3, n: 2 });
  });
});

describe("speed chart copies never go to the server", () => {
  it("account/node speed chart cache is not a durable panel key", async () => {
    const { isNotDurableKey } = await import("@/lib/panel-retention");
    expect(isNotDurableKey("grvpn.nodeSpeedHist.v2.acct:vless-dce7194a")).toBe(true);
    expect(isNotDurableKey("grvpn.accounts.v1")).toBe(false);
  });
});
