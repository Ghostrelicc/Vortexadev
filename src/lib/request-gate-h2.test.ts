import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

async function gateFor(protocol: string) {
  vi.resetModules();
  vi.stubGlobal("window", globalThis.window ?? {});
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ nextHopProtocol: protocol } as any]);
  return import("./request-gate");
}

describe("request gate sizing", () => {
  it("keeps the 3-read budget on HTTP/1.1", async () => {
    const gate = await gateFor("http/1.1");
    expect(gate.requestGateStats().sharedCapacity).toBe(4);
  });

  it("allows 12 parallel reads on HTTP/2", async () => {
    const gate = await gateFor("h2");
    expect(gate.requestGateStats().sharedCapacity).toBe(13);
  });
});
