import { afterEach, expect, it, vi } from "vitest";

vi.mock("./nodes-store", () => ({ listNodes: () => [], countryName: vi.fn(), flagFor: vi.fn(), cityLabel: vi.fn() }));
vi.mock("./infra-providers-store", () => ({ listProviders: () => [] }));
vi.mock("./node-provider-display", () => ({ providerFor: vi.fn() }));
vi.mock("./account-node-scope-store", () => ({ scopeAllowsNode: vi.fn(), scopeAllowsProtocol: vi.fn() }));
vi.mock("./node-configs-store", () => ({ allNodeConfigs: () => ({}), accountConfigMap: () => ({ "old-account": ["day-four-config"] }) }));

afterEach(() => vi.unstubAllGlobals());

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
  expect(payload.accountConfigs["old-account"]).toEqual(["day-four-config"]);
  await syncFleetToAgent([{ id: "old-account", protocol: "vless" }], { merge: true });
  expect(fetcher).toHaveBeenCalledTimes(2);
});