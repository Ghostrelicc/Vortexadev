import { describe, expect, it } from "vitest";
import { hourlyBuckets, liveRateFromSeries } from "./user-series-store";

describe("remote account series identity", () => {
  it("reads buckets keyed by a stable account id before legacy aliases", () => {
    const now = Math.floor(Date.now() / 60_000) * 60_000;
    const series = {
      "account-uuid": {
        m: { [now]: [900, 100] as [number, number] },
        h: { [now]: [900, 100] as [number, number] },
      },
    };

    const rows = hourlyBuckets(series, "account-uuid", "display-name");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ txBytes: 900, rxBytes: 100 });
    expect(liveRateFromSeries(series, "account-uuid", "display-name").downBps).toBeGreaterThan(0);
  });
});