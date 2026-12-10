import { describe, expect, it } from "vitest";
import { clockHourPair } from "./hour-periods";

const HOUR = 3_600_000;
const base = Date.UTC(2026, 10, 8, 11, 0, 0);

describe("clockHourPair", () => {
  it("last hour reads the previous clock hour, not the current one", () => {
    const rows = [
      { t: new Date(base - HOUR).toISOString(), rxBytes: 100, txBytes: 400 },
      { t: new Date(base).toISOString(), rxBytes: 10, txBytes: 40 },
    ];
    const { thisHour, lastHour } = clockHourPair(rows, base + 20 * 60_000);
    expect(thisHour.total).toBe(50);
    expect(lastHour.total).toBe(500);
  });

  it("last hour is 0 when only the current hour has traffic", () => {
    const rows = [{ t: new Date(base).toISOString(), rxBytes: 10, txBytes: 40 }];
    const { thisHour, lastHour } = clockHourPair(rows, base + 5 * 60_000);
    expect(thisHour.total).toBe(50);
    expect(lastHour.total).toBe(0);
  });
});
