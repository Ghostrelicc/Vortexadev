import { beforeEach, describe, expect, it, vi } from "vitest";

const agentFetch = vi.fn();

vi.mock("@/lib/fleet.server", () => ({
  agentFetch,
}));

describe("agentRead", () => {
  beforeEach(() => {
    agentFetch.mockReset();
    vi.resetModules();
  });

  it("bypasses a cached pre-create account list when fresh is requested", async () => {
    agentFetch
      .mockResolvedValueOnce([{ id: "old" }])
      .mockResolvedValueOnce([{ id: "old" }, { id: "new" }]);
    const { agentRead } = await import("./agent-read.server");
    const call = { origin: "http://panel", cookie: "", apiPrefix: "/api" } as never;

    await expect(agentRead(call, "/accounts")).resolves.toEqual([{ id: "old" }]);
    await expect(agentRead(call, "/accounts")).resolves.toEqual([{ id: "old" }]);
    await expect(agentRead(call, "/accounts", { forceRefresh: true })).resolves.toEqual([
      { id: "old" },
      { id: "new" },
    ]);
    expect(agentFetch).toHaveBeenCalledTimes(2);
  });
});