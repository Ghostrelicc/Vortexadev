// A browser holding an older copy of a node must not put back the domain an
// admin replaced later; the newer admin edit stamp wins on the server.
import { beforeEach, describe, expect, it, vi } from "vitest";

const kv = new Map<string, unknown>();
vi.mock("@/lib/panel-store.server", () => ({
  kvGet: (k: string) => kv.get(k) ?? null,
  kvPut: (k: string, v: unknown) => { kv.set(k, v); return true; },
}));
vi.mock("./panel-store.server", () => ({
  kvGet: (k: string) => kv.get(k) ?? null,
  kvPut: (k: string, v: unknown) => { kv.set(k, v); return true; },
}));

beforeEach(() => {
  kv.clear();
  vi.resetModules();
  kv.set("panel:kv:nodes.v1", [
    { id: "sg-sin-02", uuid: "u-2", vpnDomain: "sg-sin02-new.example.com", adminEditedAt: 2000 },
  ]);
});

describe("registry guard and admin edit stamps", () => {
  it("keeps the newer stored domain when an older copy is written", async () => {
    const { guardNodeRegistryWrite } = await import("@/lib/node-registry-guard.server");
    const res = guardNodeRegistryWrite([
      { id: "sg-sin-02", uuid: "u-2", vpnDomain: "old.example.com", adminEditedAt: 1000 },
    ]);
    expect((res.value as Array<{ vpnDomain: string }>)[0].vpnDomain).toBe("sg-sin02-new.example.com");
  });

  it("rejects stale server status changes and accepts a later operator start", async () => {
    const { guardNodeRegistryWrite } = await import("@/lib/node-registry-guard.server");
    const id = { id: "sg-sin-02", uuid: "u-2" };
    kv.set("panel:kv:nodes.v1", [{ ...id, status: "disabled", statusEditedAt: 2000 }]);

    const stale = guardNodeRegistryWrite([{ ...id, status: "enabled", statusEditedAt: 1000 }]);
    expect(stale.value).toMatchObject([{ status: "disabled", statusEditedAt: 2000 }]);

    const start = guardNodeRegistryWrite([{ ...id, status: "enabled", statusEditedAt: 3000 }]);
    expect(start.value).toMatchObject([{ status: "enabled", statusEditedAt: 3000 }]);
  });

  it("accepts a newer admin edit", async () => {
    const { guardNodeRegistryWrite } = await import("@/lib/node-registry-guard.server");
    const res = guardNodeRegistryWrite([
      { id: "sg-sin-02", uuid: "u-2", vpnDomain: "newest.example.com", adminEditedAt: 3000 },
    ]);
    expect((res.value as Array<{ vpnDomain: string }>)[0].vpnDomain).toBe("newest.example.com");
  });
});
