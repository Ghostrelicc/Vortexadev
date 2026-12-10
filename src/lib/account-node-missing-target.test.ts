// Regression: an account assigned to local-01 PLUS another node was delivered
// to local-01 only, and the admin was told nothing.
//
// Two halves are locked down here:
//
//   1. pushUsersForAccount() must return a result for EVERY node the scope
//      names. A ticked node that matches no registry row used to be filtered
//      out silently, so the response contained just the node(s) that resolved
//      and the UI reported success.
//   2. reportAccountPushOutcome() must surface PushResult.detail — the string
//      the server already computes ("node not paired", "HTTP 502", …) — instead
//      of dropping it.

import { beforeEach, describe, expect, it, vi } from "vitest";

const kv = new Map<string, unknown>();

vi.mock("@/lib/panel-store.server", () => ({
  kvGet: (k: string) => kv.get(k) ?? null,
  kvPut: (k: string, v: unknown) => { kv.set(k, v); return true; },
  persist: { hydrate: () => {}, saveUserSet: () => {}, readUserSet: () => null },
}));

const written: Array<{ nodeId: string; set: any }> = [];
vi.mock("@/lib/heartbeat/user-sets.server", () => ({
  writeNodeUserSet: (nodeId: string, set: unknown) => {
    written.push({ nodeId, set });
    return { rev: `r${written.length}` };
  },
  readNodeUserSet: (nodeId: string) => {
    const hit = [...written].reverse().find((w) => w.nodeId === nodeId);
    return hit ? { users: hit.set } : null;
  },
}));

vi.mock("@/lib/node-secret-vault.server", () => ({ getNodeBearer: () => "bearer" }));
vi.mock("@/lib/node-policy.server", () => ({ buildNodePolicyServer: async () => ({ ports: {} }) }));

let accounts: any[] = [];
let localApply: { ok: boolean; queued?: boolean } = { ok: true };
vi.mock("@/lib/fleet.server", () => ({
  internalAgentCall: () => ({}),
  readFleetUsage: () => ({}),
  agentFetch: async (_call: unknown, path: string) => {
    if (path === "/accounts") return accounts;
    if (path === "/nodes/local/apply") return localApply;
    return null;
  },
}));

const NODES_KEY = "panel:kv:nodes.v1";
const SCOPES_KEY = "panel:kv:accountScopes.v1";

// Both hostless so they take the in-process local-apply branch: this test is
// about which nodes get a RESULT, not about the transport.
const localNode = { id: "local-01", uuid: "uuid-local", protocols: ["xray"], provisioned: true };

let sync: typeof import("./node-sync.server");

beforeEach(async () => {
  kv.clear();
  written.length = 0;
  accounts = [];
  localApply = { ok: true };
  vi.resetModules();
  sync = await import("./node-sync.server");
});

describe("pushUsersForAccount reports every assigned node", () => {
  it("reports a scoped node that is missing from the panel registry as failed", async () => {
    accounts = [{ id: "acct-1", username: "u1", protocol: "vless", transports: ["ws"], status: "active" }];
    kv.set(NODES_KEY, [localNode]); // the second picked node never registered
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: ["local-01", "de-fra-07"] } });

    const results = await sync.pushUsersForAccount("acct-1");
    const byNode = new Map(results.map((r) => [r.nodeId, r]));

    expect([...byNode.keys()].sort()).toEqual(["de-fra-07", "local-01"]);
    expect(byNode.get("local-01")!.ok).toBe(true);
    expect(byNode.get("de-fra-07")!.ok).toBe(false);
    expect(byNode.get("de-fra-07")!.detail).toMatch(/not in the panel's node registry/i);
  });

  it("sends the node's WARP assignment and waits for the local heartbeat to confirm it", async () => {
    accounts = [{ id: "acct-1", username: "u1", protocol: "vless", transports: ["ws"], status: "active" }];
    kv.set(NODES_KEY, [localNode]);
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: ["local-01"] } });
    kv.set("panel:kv:accountOutbounds.v1", {
      "acct-1": { byNode: { "local-01": "warp-local", "another-node": "warp-remote" } },
    });
    localApply = { ok: true, queued: true };

    const result = await sync.pushUsersToNode(localNode);
    expect(written[0].set.xray[0].outboundId).toBe("warp-local");
    expect(result).toMatchObject({ ok: true, mirrored: true, applied: false });
  });

  it("stays quiet about nodes the account was never assigned to", async () => {
    accounts = [{ id: "acct-1", username: "u1", protocol: "vless", transports: ["ws"], status: "active" }];
    kv.set(NODES_KEY, [localNode, { id: "sg-sin-02", uuid: "uuid-sg", protocols: ["xray"] }]);
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: ["local-01"] } });

    const results = await sync.pushUsersForAccount("acct-1");
    expect(results.map((r) => r.nodeId)).toEqual(["local-01"]);
  });

  it("matches an assignment stored by uuid without inventing a missing node", async () => {
    accounts = [{ id: "acct-1", username: "u1", protocol: "vless", transports: ["ws"], status: "active" }];
    kv.set(NODES_KEY, [localNode]);
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: ["uuid-local"] } });

    const results = await sync.pushUsersForAccount("acct-1");
    expect(results.map((r) => r.nodeId)).toEqual(["local-01"]);
    expect(results[0]!.ok).toBe(true);
  });
});

// ── UI reporting ────────────────────────────────────────────────────────────
const toasts: Array<{ level: string; title: string; description?: string }> = [];
vi.mock("sonner", () => ({
  toast: {
    error: (title: string, o?: { description?: string }) =>
      toasts.push({ level: "error", title, description: o?.description }),
    warning: (title: string, o?: { description?: string }) =>
      toasts.push({ level: "warning", title, description: o?.description }),
    success: (title: string) => toasts.push({ level: "success", title }),
  },
}));

describe("reportAccountPushOutcome", () => {
  beforeEach(() => { toasts.length = 0; });

  it("names the node and the server's reason when delivery fails", async () => {
    const { reportAccountPushOutcome } = await import("./account-push-report");
    reportAccountPushOutcome("u1", [
      { node: { id: "local-01" }, result: { ok: true, applied: true, detail: "applied locally x1/s0/z0" } },
      { node: { id: "de-fra-07" }, result: { ok: false, detail: "node not paired — waiting for handshake" } },
    ]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]!.level).toBe("error");
    expect(toasts[0]!.title).toContain("1 selected node");
    expect(toasts[0]!.description).toContain("de-fra-07");
    expect(toasts[0]!.description).toContain("not paired");
  });

  it("warns when a node only got the panel mirror, not a live apply", async () => {
    const { reportAccountPushOutcome } = await import("./account-push-report");
    reportAccountPushOutcome("u1", [
      { node: { id: "de-fra-07" }, result: { ok: true, mirrored: true, detail: "queued for first heartbeat (node not paired yet)" } },
    ]);
    expect(toasts[0]!.level).toBe("warning");
    expect(toasts[0]!.description).toContain("queued for first heartbeat");
  });

  it("says nothing when every selected node applied the account", async () => {
    const { reportAccountPushOutcome } = await import("./account-push-report");
    reportAccountPushOutcome("u1", [
      { node: { id: "local-01" }, result: { ok: true, applied: true, detail: "applied locally x1/s0/z0" } },
      { node: { id: "de-fra-07" }, result: { ok: true, applied: true, detail: "synced x1/s0/z0" } },
    ]);
    expect(toasts).toHaveLength(0);
  });
});
