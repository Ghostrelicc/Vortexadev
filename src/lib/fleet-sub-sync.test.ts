import { afterEach, expect, it, vi } from "vitest";

vi.mock("./nodes-store", () => ({ listNodes: () => [], nodesHydrated: () => scopeState.nodesHydrated, countryName: vi.fn(), flagFor: vi.fn(), cityLabel: vi.fn() }));
vi.mock("./infra-providers-store", () => ({ listProviders: () => [] }));
vi.mock("./node-provider-display", () => ({ providerFor: vi.fn() }));
const { scopeState } = vi.hoisted(() => ({
  scopeState: { hydrated: true, nodesHydrated: true, pending: new Set<string>() },
}));
vi.mock("./account-node-scope-store", () => ({
  allScopes: () => ({ "old-account": { restricted: true, nodes: ["temporarily-missing-node"], protoByNode: {} } }),
  refreshScopesFromServer: vi.fn(),
  scopesHydrated: () => scopeState.hydrated,
  unconfirmedScopeIds: () => scopeState.pending,
}));
vi.mock("./node-configs-store", () => ({ allNodeConfigs: () => ({}), accountConfigMap: () => ({ "old-account": ["day-four-config"] }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  scopeState.hydrated = true;
  scopeState.nodesHydrated = true;
  scopeState.pending.clear();
});

it("retries a failed subscription mirror instead of permanently caching the rejected assignment", async () => {
  vi.resetModules();
  vi.stubGlobal("window", { location: { hostname: "panel.example.com" } });
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetcher);
  const { syncFleetToAgent } = await import("./fleet-sub-sync");
  await syncFleetToAgent([{ id: "old-account", protocol: "vless" }], { merge: true });
  await syncFleetToAgent([{ id: "old-account", protocol: "vless" }], { merge: true });
  expect(fetcher).toHaveBeenCalledTimes(2);
  const payload = JSON.parse(fetcher.mock.calls[1][1].body);
  expect(payload.scopes["old-account"]).toEqual(["temporarily-missing-node"]);
  expect(payload.accountConfigs["old-account"]).toEqual(["day-four-config"]);
  await syncFleetToAgent([{ id: "old-account", protocol: "vless" }], { merge: true });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("leaves saved assignments untouched until scopes load and pending edits are confirmed", async () => {
  vi.resetModules();
  vi.stubGlobal("window", { location: { hostname: "panel.example.com" } });
  const fetcher = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetcher);
  const { syncFleetToAgent } = await import("./fleet-sub-sync");
  scopeState.hydrated = false;
  scopeState.nodesHydrated = false;
  await syncFleetToAgent(["old-account"]);
  const initial = JSON.parse(fetcher.mock.calls[0][1].body);
  expect(initial).not.toHaveProperty("scopes");
  expect(initial).not.toHaveProperty("nodes");
  expect(initial).not.toHaveProperty("configs");
  scopeState.hydrated = true;
  scopeState.pending.add("old-account");
  await syncFleetToAgent(["old-account"]);
  expect(JSON.parse(fetcher.mock.calls[1][1].body).scopes).toEqual({});
  scopeState.pending.clear();
  await syncFleetToAgent(["old-account"]);
  expect(JSON.parse(fetcher.mock.calls[2][1].body).scopes).toEqual({ "old-account": ["temporarily-missing-node"] });
});
