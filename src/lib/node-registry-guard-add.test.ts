// Adding a node must not lose the new node's own configuration.
//
// The server-side registry guard has to protect the same fields the browser
// store protects. It used to guard only the domains and a couple of labels, so a
// stale tab's snapshot could land and the freshly added node came back with an
// empty address, SSH port, city or protocol list.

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

const stored = [
  {
    id: "de-fra-09",
    uuid: "uuid-C",
    ip: "5.6.7.8",
    panelDomain: "node.example.com",
    vpnDomain: "vpn.example.com",
    city: "Frankfurt",
    sshPort: 2222,
    protocols: ["xray", "ssh"],
  },
];

beforeEach(() => {
  kv.clear();
  vi.resetModules();
  kv.set("panel:kv:nodes.v1", stored);
});

describe("registry guard keeps a newly added node intact", () => {
  it("a thin snapshot cannot blank the node's fields", async () => {
    const { guardNodeRegistryWrite } = await import("./node-registry-guard.server");
    const thin = [
      { id: "de-fra-09", uuid: "uuid-C", ip: "", panelDomain: "", vpnDomain: "", city: "", sshPort: 0, protocols: [] },
    ];
    const out = guardNodeRegistryWrite(thin).value as any[];
    expect(out[0].ip).toBe("5.6.7.8");
    expect(out[0].panelDomain).toBe("node.example.com");
    expect(out[0].vpnDomain).toBe("vpn.example.com");
    expect(out[0].city).toBe("Frankfurt");
    expect(out[0].sshPort).toBe(2222);
    expect(out[0].protocols).toEqual(["xray", "ssh"]);
  });

  it("a real change still wins", async () => {
    const { guardNodeRegistryWrite } = await import("./node-registry-guard.server");
    const edited = [{ id: "de-fra-09", uuid: "uuid-C", ip: "9.9.9.9", panelDomain: "new.example.com" }];
    const out = guardNodeRegistryWrite(edited).value as any[];
    expect(out[0].ip).toBe("9.9.9.9");
    expect(out[0].panelDomain).toBe("new.example.com");
    expect(out[0].vpnDomain).toBe("vpn.example.com");
  });
});
