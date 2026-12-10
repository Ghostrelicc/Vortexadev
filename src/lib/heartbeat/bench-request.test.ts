import { describe, expect, it, vi } from "vitest";

const store: Record<string, unknown> = {};
vi.mock("@/lib/panel-store.server", () => ({
  kvGet: (k: string) => store[k],
  kvPut: (k: string, v: unknown) => { store[k] = v; return true; },
}));

describe("benchmark requests travel in the heartbeat reply", () => {
  it("sends the request until the node reports it done", async () => {
    const { requestBench, benchRequestFor } = await import("./bench-request.server");
    const req = requestBench("n1", 1_000);
    expect(benchRequestFor("n1", "", 2_000)).toBe(req.id);
    expect(benchRequestFor("n1", req.id, 2_000)).toBeNull();
  });

  it("stops re-sending a request after 30 minutes", async () => {
    const { requestBench, benchRequestFor } = await import("./bench-request.server");
    requestBench("n2", 0);
    expect(benchRequestFor("n2", "", 31 * 60_000)).toBeNull();
  });
});
