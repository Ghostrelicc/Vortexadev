import { afterEach, expect, it, vi } from "vitest";

vi.mock("./panel-kv", () => ({ kvGet: vi.fn(), kvPatch: vi.fn() }));

async function setup() {
  vi.resetModules();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  vi.stubGlobal("CustomEvent", class { constructor(public type: string) {} });
  const kv = await import("./panel-kv");
  vi.mocked(kv.kvGet).mockReset();
  vi.mocked(kv.kvPatch).mockReset().mockResolvedValue({});
  const store = await import("./node-configs-store");
  return { store, kv };
}

afterEach(() => vi.unstubAllGlobals());

it("loads an existing account's newly assigned config four days later", async () => {
  const { store, kv } = await setup();
  vi.mocked(kv.kvGet).mockImplementation(async (key) => key === store.ACCOUNT_CONFIGS_KV ? { "acct-old": ["original"] } : {});
  await store.hydrateNodeConfigs(true);
  expect(store.accountConfigIds("acct-old")).toEqual(["original"]);
  vi.mocked(kv.kvGet).mockImplementation(async (key) => key === store.ACCOUNT_CONFIGS_KV ? { "acct-old": ["original", "assigned-day-four"] } : {});
  await store.hydrateNodeConfigs(true);
  expect(store.accountConfigIds("acct-old")).toEqual(["original", "assigned-day-four"]);
});

it("does not let a stale server read erase a newly saved assignment", async () => {
  const { store, kv } = await setup();
  let resolve: ((value: Record<string, string[]>) => void) | undefined;
  vi.mocked(kv.kvGet).mockImplementation(async (key) => key === store.ACCOUNT_CONFIGS_KV
    ? await new Promise<Record<string, string[]>>((done) => { resolve = done; }) : {});
  const hydration = store.hydrateNodeConfigs(true);
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  await store.setAccountConfigIds("acct-old", ["new-config"]);
  resolve?.({ "acct-old": ["old-config"] });
  await hydration;
  expect(store.accountConfigIds("acct-old")).toEqual(["new-config"]);
});

it("preserves an assignment whose durable save failed during refresh", async () => {
  const { store, kv } = await setup();
  vi.mocked(kv.kvPatch).mockResolvedValue(null);
  expect(await store.setAccountConfigIds("acct-old", ["new-config"])).toBe(false);
  vi.mocked(kv.kvGet).mockResolvedValue({});
  await store.hydrateNodeConfigs(true);
  expect(store.accountConfigIds("acct-old")).toEqual(["new-config"]);
});