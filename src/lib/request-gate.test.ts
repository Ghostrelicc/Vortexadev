import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function freshGates() {
  vi.resetModules();
  const requestGate = await import("./request-gate");
  const rpcGate = await import("./rpc-gate");
  return { requestGate, rpcGate };
}

describe("shared browser connection gate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shares one four-slot budget across reads and RPCs", async () => {
    const { requestGate } = await freshGates();
    const releases = await Promise.all([
      requestGate.acquireReadSlot(),
      requestGate.acquireReadSlot(),
      requestGate.acquireReadSlot(),
      requestGate.acquireRpcSlot(false),
    ]);

    const queued = requestGate.acquireRpcSlot(false);

    expect(requestGate.requestGateStats()).toMatchObject({
      active: 3,
      queued: 0,
      sharedActive: 4,
      sharedCapacity: 4,
    });
    expect(requestGate.rpcSlotStats()).toMatchObject({
      active: 1,
      queued: 1,
      sharedActive: 4,
      sharedCapacity: 4,
    });

    vi.advanceTimersByTime(20_000);
    await expect(queued).rejects.toMatchObject({
      name: "ConnectionSlotTimeoutError",
    });
    releases.forEach((release) => release());
  });

  it("times out reads that wait too long for a slot", async () => {
    const { requestGate } = await freshGates();
    const releases = await Promise.all([
      requestGate.acquireReadSlot(),
      requestGate.acquireReadSlot(),
      requestGate.acquireReadSlot(),
    ]);

    const queued = requestGate.acquireReadSlot();
    expect(requestGate.requestGateStats().queued).toBe(1);

    vi.advanceTimersByTime(20_000);
    await expect(queued).rejects.toThrow("Timed out waiting for a connection slot");
    expect(requestGate.requestGateStats().queued).toBe(0);

    releases.forEach((release) => release());
  });

  it("removes aborted queued reads before they open a connection", async () => {
    const { requestGate } = await freshGates();
    const releases = await Promise.all([
      requestGate.acquireReadSlot(),
      requestGate.acquireReadSlot(),
      requestGate.acquireReadSlot(),
    ]);
    const ctrl = new AbortController();

    const queued = requestGate.acquireReadSlot(false, ctrl.signal);
    expect(requestGate.requestGateStats().queued).toBe(1);

    ctrl.abort(new DOMException("route left", "AbortError"));
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(requestGate.requestGateStats().queued).toBe(0);

    releases.forEach((release) => release());
  });

  it("removes aborted queued RPCs before rpcFetch reaches fetch", async () => {
    const { rpcGate } = await freshGates();
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    let started = 0;

    void rpcGate.rpcFetch(
      "/api/public/node-rpc",
      { method: "POST", body: JSON.stringify({ method: "node.status" }) },
      { onStart: () => { started += 1; } },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toBe(1);

    const ctrl = new AbortController();
    const queued = rpcGate.rpcFetch(
      "/api/public/node-rpc",
      { method: "POST", body: JSON.stringify({ method: "node.status" }), signal: ctrl.signal },
    );
    expect(rpcGate.rpcGateStats().queued).toBe(1);

    ctrl.abort(new DOMException("route left", "AbortError"));
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(rpcGate.rpcGateStats().queued).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
