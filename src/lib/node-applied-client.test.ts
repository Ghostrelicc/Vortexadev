import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), queryFn: undefined as (() => Promise<unknown>) | undefined }));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: { queryFn: () => Promise<unknown> }) => {
  mocks.queryFn = options.queryFn;
  return { data: undefined, isLoading: false, refetch: vi.fn() };
} }));
vi.mock("react", () => ({ useMemo: (fn: () => unknown) => fn() }));
vi.mock("@/lib/nodes-store", () => ({ useNodes: () => [] }));
vi.mock("@/lib/api", () => ({ req: mocks.request }));
vi.mock("@/lib/node-applied.functions", () => ({ getNodeAppliedReport: async () => ({ nodes: [] }) }));

import { useAppliedFleet } from "./node-applied-client";

it("reads installed confirmations without duplicating the API prefix", async () => {
  mocks.request.mockResolvedValue({ nodes: [{ nodeId: "sg-sin-02", confirmedAt: 1000, pushed: 3 }], fleetPushed: 3 });
  useAppliedFleet();
  if (!mocks.queryFn) throw new Error("Missing report query");
  const result = await mocks.queryFn() as { fleetPushed: number; byNode: Map<string, unknown> };
  expect(mocks.request).toHaveBeenCalledWith("/nodes/applied-report");
  expect(result.fleetPushed).toBe(3);
  expect(result.byNode.has("sg-sin-02")).toBe(true);
});
it("does not crash when cached data has byNode as a plain object", async () => {
  const rq = await import("@tanstack/react-query");
  const spy = vi.spyOn(rq, "useQuery");
  spy.mockReturnValueOnce({ data: { byNode: {}, fleetPushed: 0 }, isLoading: false, refetch: vi.fn() } as never);
  expect(() => useAppliedFleet()).not.toThrow();
});
