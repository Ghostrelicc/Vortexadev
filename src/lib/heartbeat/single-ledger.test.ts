import { describe, expect, it } from "vitest";
import { ingestNodeDelta } from "./usage-hourly.server";

describe("single authoritative ledger", () => {
  it("does not accrue self-reported agent deltas (heartbeat cumulative owns it)", async () => {
    const { readUserSeries, readNodeHourly } = await import("./usage-hourly.server");
    const before = JSON.stringify({ s: readUserSeries(), n: readNodeHourly() });
    ingestNodeDelta("node-1", { "acct-1": 10_000_000 }, { "acct-1": 9_000_000 }, { "acct-1": 1_000_000 });
    const after = JSON.stringify({ s: readUserSeries(), n: readNodeHourly() });
    expect(after).toBe(before);
  });
});
