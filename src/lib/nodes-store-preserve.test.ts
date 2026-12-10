// Regression test for "clicking Update wipes a node's data limit + VPN domain".
//
// trafficLimitGiB and vpnDomain are admin-only, panel-local fields: no node
// reports them back. Background writers (heartbeat sync, discovery backfill,
// the post-update `{ ...row, version }` merge) may hold a stale or
// default-constructed row where they are 0 / "". upsertNode() must never let
// such a write blank them — only an explicit admin edit may.

import { beforeEach, describe, expect, it, vi } from "vitest";

function installFakeStorage() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size; },
  };
  (globalThis as any).window = {
    localStorage: storage,
    addEventListener: () => {},
    dispatchEvent: () => true,
    setTimeout: () => 0,
  };
  (globalThis as any).localStorage = storage;
}

let mod: typeof import("./nodes-store");

beforeEach(async () => {
  installFakeStorage();
  vi.resetModules();
  mod = await import("./nodes-store");
});

function baseRow(): import("./nodes-store").NodeRow {
  return {
    id: "it-mil-01", uuid: "11111111-1111-1111-1111-111111111111",
    country: "IT", city: "mil", seq: 1, tag: "it-mil-01",
    ip: "1.2.3.4", panelDomain: "panel.example.com", vpnDomain: "vpn.example.com",
    agentPort: 4001, allowedPanelIps: [], bearerSecret: "", mTlsFingerprint: "",
    protocols: ["ssh"], xrayTransports: ["vless-ws"], xhttpMode: ["auto"],
    trafficLimitGiB: 2048, trafficUsedBytes: 0, status: "enabled",
    lastSeenAt: Date.now(), installedAt: Date.now(), downServices: [],
    lastError: "", version: "1.31.10", isMaster: false, provisioned: true,
    createdAt: Date.now(),
  } as import("./nodes-store").NodeRow;
}

describe("upsertNode keeps admin-only node settings", () => {
  it("a healthy server heartbeat clears degraded state cached before the update", () => {
    const now = Date.now();
    const remote = { ...baseRow(), lastSeenAt: now, downServices: [], version: "2.32.0" };
    const local = { ...baseRow(), lastSeenAt: now - 60_000, downServices: ["xray"], version: "2.31.0" };
    const merged = mod.mergeNodeRow(remote, local);
    expect(merged.downServices).toEqual([]);
    expect(merged.lastSeenAt).toBe(now);
    expect(merged.version).toBe("2.32.0");
    expect(mod.liveStatus(merged)).toBe("online");
  });
  it("preserves a newer stop and lets a later operator start replace it", () => {
    const remote = { ...baseRow(), status: "disabled" as const, statusEditedAt: 100 };
    const stale = { ...baseRow(), statusEditedAt: 50 };
    const started = { ...baseRow(), statusEditedAt: 150 };
    expect(mod.mergeNodeRow(remote, stale).status).toBe("disabled");
    expect(mod.mergeNodeRow(remote, started).status).toBe("enabled");
  });

  it("a background write cannot blank trafficLimitGiB / vpnDomain", () => {
    mod.upsertNode(baseRow(), { adminEdit: true });
    // What the post-update merge / a default-constructed discovery row looks like.
    mod.upsertNode({ ...baseRow(), trafficLimitGiB: 0, vpnDomain: "", version: "1.32.0" });
    const row = mod.listNodes().find((r) => r.id === "it-mil-01")!;
    expect(row.trafficLimitGiB).toBe(2048);
    expect(row.vpnDomain).toBe("vpn.example.com");
    expect(row.version).toBe("1.32.0"); // everything else still merges
  });

  it("an explicit admin edit may still clear them", () => {
    mod.upsertNode(baseRow(), { adminEdit: true });
    mod.upsertNode({ ...baseRow(), trafficLimitGiB: 0, vpnDomain: "" }, { adminEdit: true });
    const row = mod.listNodes().find((r) => r.id === "it-mil-01")!;
    expect(row.trafficLimitGiB).toBe(0);
    expect(row.vpnDomain).toBe("");
  });
});

