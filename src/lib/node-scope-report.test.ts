// Locks down the "zero xray users on a node" diagnostics.
//
// explainNodeUserSet() must give the SAME verdicts the real builder acts on,
// and must name the actual reason an account was dropped — that is the whole
// point of the endpoint (a bare "synced x0/s0/z0" is unactionable).

import { describe, expect, it, vi, beforeEach } from "vitest";

const kv: Record<string, unknown> = {};

vi.mock("@/lib/panel-store.server", () => ({
  kvGet: (k: string) => kv[k],
  kvPut: (k: string, v: unknown) => {
    kv[k] = v;
  },
  persist: { hydrate: () => {}, saveUserSet: () => {}, readUserSet: () => null },
}));
vi.mock("@/lib/heartbeat/user-sets.server", () => ({
  writeNodeUserSet: () => ({ rev: "r1" }),
  readNodeUserSet: () => undefined,
}));
vi.mock("@/lib/node-secret-vault.server", () => ({ getNodeBearer: () => "" }));
vi.mock("@/lib/node-policy.server", () => ({ buildNodePolicyServer: async () => ({}) }));
vi.mock("@/lib/panel-security", () => ({ internalAuthToken: () => "t" }));

const DEFAULT_ACCOUNTS = [
  { id: "a1", username: "alice", protocol: "vless", uuid: "u-alice", status: "active" },
  { id: "a2", username: "bob", protocol: "vless", uuid: "u-bob", status: "active" },
  { id: "a3", username: "carol", protocol: "ssh", status: "active" }, // no password
];

let accounts: Record<string, unknown>[] = [...DEFAULT_ACCOUNTS];

vi.mock("@/lib/fleet.server", () => ({
  internalAgentCall: () => ({}),
  agentFetch: async (_c: unknown, path: string) => (path === "/accounts" ? accounts : null),
  readFleetUsage: () => ({}),
}));

const SCOPES_KEY = "panel:kv:accountScopes.v1";

const node = {
  id: "sg-sin-02",
  uuid: "11111111-2222-3333-4444-555555555555",
  provisioned: true,
  protocols: ["ssh", "xray", "zivpn"],
};

let mod: typeof import("./node-sync.server");

beforeEach(async () => {
  for (const k of Object.keys(kv)) delete kv[k];
  accounts = [...DEFAULT_ACCOUNTS];
  vi.resetModules();
  mod = await import("./node-sync.server");
});

describe("explainNodeUserSet", () => {
  it("uses an account UUID keyed scope for a protocol row", async () => {
    accounts = [
      {
        id: "vless-row-1",
        accountUuid: "account-uuid-1",
        uuid: "credential-uuid-1",
        username: "doctor",
        protocol: "vless",
        transports: ["ws"],
        status: "active",
      },
    ];
    const nodeB = { ...node, id: "sg-sin-09", uuid: "uuid-B" };
    kv[SCOPES_KEY] = {
      "account-uuid-1": { restricted: true, nodes: ["uuid-B"] },
    };
    const r = await mod.explainNodeUserSet(nodeB);
    expect(r.verdicts[0]).toMatchObject({ included: true, explicit: true });
    expect(r.counts.xray).toBe(1);
  });

  it("excludes unscoped accounts from a remote node", async () => {
    const r = await mod.explainNodeUserSet(node);
    expect(r.considered).toBe(3);
    expect(r.counts.xray).toBe(0);
    expect(r.verdicts.find((v) => v.username === "alice")?.reason).toMatch(/no assigned node/i);
    expect(r.verdicts.find((v) => v.username === "carol")?.reason).toMatch(/no assigned node/i);
  });

  it("allows an account explicitly assigned to local-01 despite stale node metadata", async () => {
    const local = { ...node, id: "local-01", isMaster: false, provisioned: false };
    kv[SCOPES_KEY] = {
      a1: { restricted: true, nodes: ["local-01"] },
      a2: { restricted: true, nodes: ["local-01"] },
      a3: { restricted: true, nodes: ["local-01"] },
    };
    const r = await mod.explainNodeUserSet(local);
    expect(r.counts.xray).toBe(2);
    expect(r.verdicts.find((v) => v.username === "alice")?.included).toBe(true);
    expect(r.verdicts.find((v) => v.username === "alice")?.reason).toBe("");
  });

  it("names the node an account is restricted to when it is not this one", async () => {
    kv["panel:kv:accountScopes.v1"] = { a1: { restricted: true, nodes: ["sg-sin-05"] } };
    const r = await mod.explainNodeUserSet(node);
    const alice = r.verdicts.find((v) => v.username === "alice")!;
    expect(alice.included).toBe(false);
    expect(alice.reason).toContain("sg-sin-05");
    // bob and carol carry no scope at all: assignment is opt-in, so nobody ships.
    expect(r.counts.xray).toBe(0);
  });

  it("an explicit tick overrides a stale protocols list; unticked accounts stay out", async () => {
    kv["panel:kv:accountScopes.v1"] = {
      a1: { restricted: true, nodes: ["11111111-2222-3333-4444-555555555555"] },
    };
    const stale = { ...node, protocols: ["ssh"] };
    const r = await mod.explainNodeUserSet(stale);
    expect(r.verdicts.find((v) => v.username === "alice")?.included).toBe(true); // explicit
    expect(r.verdicts.find((v) => v.username === "bob")?.reason).toMatch(/no assigned node/i);
  });

  it("empty node protocols fall back to all three instead of dropping everyone", async () => {
    const fresh = { ...node, protocols: [] as string[] };
    kv["panel:kv:accountScopes.v1"] = {
      a1: { restricted: true, nodes: [fresh.uuid] },
      a2: { restricted: true, nodes: [fresh.uuid] },
    };
    const r = await mod.explainNodeUserSet(fresh);
    expect(r.node.protocolsFallback).toBe(true);
    expect(r.counts.xray).toBe(2);
  });

  it("a dead account source is an error, never 'zero users'", async () => {
    const bad = { ...node, id: "x" };
    const spy = vi.spyOn(await import("@/lib/fleet.server"), "agentFetch" as never);
    (spy as unknown as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue(null);
    await expect(mod.explainNodeUserSet(bad)).rejects.toBeInstanceOf(
      mod.AccountSourceUnavailableError,
    );
  });
});
