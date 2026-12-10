import { describe, it, expect } from "vitest";
import { NodeCache, mapNodesParallel, withTimeout } from "./node-cache";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("NodeCache", () => {
  it("serves a cached value inside the TTL and refetches after it", async () => {
    const cache = new NodeCache(1);
    let calls = 0;
    const fetcher = async () => ({ n: ++calls });

    expect(await cache.get("k", fetcher, 50)).toEqual({ n: 1 });
    expect(await cache.get("k", fetcher, 50)).toEqual({ n: 1 });
    expect(calls).toBe(1);

    await sleep(60);
    expect(await cache.get("k", fetcher, 50)).toEqual({ n: 2 });
  });

  it("collapses concurrent callers onto one in-flight request", async () => {
    const cache = new NodeCache(1);
    let calls = 0;
    const fetcher = async () => {
      calls++;
      await sleep(20);
      return calls;
    };
    const all = await Promise.all([
      cache.get("same", fetcher),
      cache.get("same", fetcher),
      cache.get("same", fetcher),
    ]);
    expect(calls).toBe(1);
    expect(all).toEqual([1, 1, 1]);
  });

  it("invalidates exact keys and patterns", async () => {
    const cache = new NodeCache(1);
    await cache.get("sessions:a", async () => 1);
    await cache.get("sessions:b", async () => 2);
    await cache.get("other:c", async () => 3);

    cache.invalidate("sessions:a");
    expect(cache.getStats().entries).toBe(2);

    cache.invalidatePattern("sessions:*");
    expect(cache.getStats().entries).toBe(1);
  });

  it("reports a hit ratio", async () => {
    const cache = new NodeCache(1);
    await cache.get("x", async () => 1);
    await cache.get("x", async () => 1);
    await cache.get("x", async () => 1);
    const stats = cache.getStats();
    expect(parseFloat(stats.hitRatio)).toBeGreaterThan(60);
  });
});

describe("withTimeout", () => {
  it("rejects a hanging call", async () => {
    await expect(withTimeout(sleep(500), 20, "slow")).rejects.toThrow(/timeout/);
  });
});

describe("mapNodesParallel", () => {
  it("queries every node concurrently, not one after another", async () => {
    const nodes = Array.from({ length: 20 }, (_, i) => ({ id: `node-${i}` }));
    const start = Date.now();
    const out = await mapNodesParallel(
      nodes,
      async (n) => {
        await sleep(50);
        return n.id;
      },
      { fallback: () => "" },
    );
    const elapsed = Date.now() - start;
    expect(out).toHaveLength(20);
    expect(out[19]).toBe("node-19");
    // Sequential would be 20 x 50ms = 1000ms.
    expect(elapsed).toBeLessThan(400);
  });

  it("falls back per node instead of failing the batch", async () => {
    const nodes = [{ id: "ok" }, { id: "bad" }];
    const out = await mapNodesParallel(
      nodes,
      async (n) => {
        if (n.id === "bad") throw new Error("unreachable");
        return "fine";
      },
      { fallback: () => "fallback" },
    );
    expect(out).toEqual(["fine", "fallback"]);
  });

  it("bounds a hanging node by the timeout", async () => {
    const start = Date.now();
    const out = await mapNodesParallel(
      [{ id: "hang" }],
      () => sleep(5_000).then(() => "never"),
      { timeoutMs: 60, fallback: () => "timed-out" },
    );
    expect(out).toEqual(["timed-out"]);
    expect(Date.now() - start).toBeLessThan(1_000);
  });
});
