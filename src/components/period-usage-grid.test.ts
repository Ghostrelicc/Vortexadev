import { describe, expect, it } from "vitest";
import { sumUsageRange } from "./period-usage-grid";

describe("sumUsageRange", () => {
  it("counts undirected local-node bytes in Total without inventing direction", () => {
    const data = [{ t: new Date(0).toISOString(), rxBytes: 0, txBytes: 0, undirectedBytes: 1200 }];

    const sum = sumUsageRange(data, 0, 1_000);

    expect(sum.total).toBe(1200);
    expect(sum.dl).toBe(0);
    expect(sum.ul).toBe(0);
    expect(sum.directionUnknown).toBe(true);
  });
});
