import { describe, expect, it } from "vitest";
import { sanitizeSelfBench } from "./self-bench";

describe("node self-benchmark from the heartbeat", () => {
  it("keeps a real measurement the node reported", () => {
    const b = sanitizeSelfBench({ ok: true, downMbps: 940, upMbps: 870, measuredAt: 123, capacity: { monthlyTiB: 80 } });
    expect(b?.ok).toBe(true);
    expect(b?.downMbps).toBe(940);
    expect(b?.capacity?.monthlyTiB).toBe(80);
  });

  it("never marks a zero-speed result as a success", () => {
    expect(sanitizeSelfBench({ ok: true, downMbps: 0, upMbps: 0 })?.ok).toBe(false);
  });

  it("ignores a missing benchmark", () => {
    expect(sanitizeSelfBench(null)).toBeNull();
    expect(sanitizeSelfBench("x")).toBeNull();
  });
});

describe("node self-benchmark states", () => {
  it("a running report keeps the last measured numbers", async () => {
    const { mergeSelfBench } = await import("./self-bench");
    const prev = sanitizeSelfBench({ ok: true, downMbps: 900, upMbps: 800, measuredAt: 1000 });
    const running = sanitizeSelfBench({ state: "running", downMbps: 0, upMbps: 0, measuredAt: 0, startedAt: 2000 });
    const m = mergeSelfBench(prev, running);
    expect(m?.state).toBe("running");
    expect(m?.downMbps).toBe(900);
  });

  it("a pending report is not treated as a finished result", () => {
    const b = sanitizeSelfBench({ state: "pending", ok: false, downMbps: 0, upMbps: 0, measuredAt: 0 });
    expect(b?.state).toBe("pending");
    expect(b?.measuredAt).toBe(0);
  });
});
