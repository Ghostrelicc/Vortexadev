// "Accounts pushed" must count what a node CONFIRMED, never what the panel
// intended. The regression this guards: a failed retry used to leave every
// surface showing the assigned count, so an account that never landed on a node
// still read as delivered (and its usage was attributed to that node).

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
let applyFails = false;
vi.mock("@/lib/fleet.server", () => ({
  internalAgentCall: () => ({}),
  readFleetUsage: () => ({}),
  agentFetch: async (_call: unknown, path: string) => {
    if (path === "/accounts") return accounts;
    if (path === "/nodes/local/apply") {
      if (applyFails) throw new Error("node unreachable");
      return { ok: true };
    }
    return null;
  },
}));

let sync: typeof import("./node-sync.server");
let store: typeof import("./node-applied-store.server");

const NODES_KEY = "panel:kv:nodes.v1";
const SCOPES_KEY = "panel:kv:accountScopes.v1";

// The PANEL box → the local-agent apply branch: same build + record path, no
// network. A hostless *remote* node deliberately refuses to apply locally (that
// bug provisioned other nodes' accounts on the panel box), so it cannot stand in
// for the local branch here.
const node = {
  id: "sg-sin-05",
  uuid: "uuid-B",
  isMaster: true,
  protocols: ["xray", "ssh"],
  provisioned: true,
};

const xrayAcct = (id: string) => ({
  id, username: id, protocol: "vless", transports: ["ws"], status: "active",
});

beforeEach(async () => {
  kv.clear();
  written.length = 0;
  accounts = [];
  applyFails = false;
  vi.resetModules();
  sync = await import("./node-sync.server");
  store = await import("./node-applied-store.server");
  kv.set(NODES_KEY, [node]);
});

describe("confirmed pushed count", () => {
  it("refreshes confirmed account IDs when a recreated account keeps its username", () => {
    store.confirmAppliedFromHeartbeat(node.id, { ssh: [{ username: "vortexa-ibrahim", accountId: "old-id" }] });
    store.confirmAppliedFromHeartbeat(node.id, { ssh: [{ username: "vortexa-ibrahim", accountId: "new-id" }] });
    expect(store.readNodeApplied(node.id)?.confirmed?.accountIds).toEqual(["new-id"]);
  });

  it("records the confirmed set after a successful push", async () => {
    accounts = [xrayAcct("a1"), xrayAcct("a2")];
    kv.set(SCOPES_KEY, {
      a1: { restricted: true, nodes: ["sg-sin-05"] },
      a2: { restricted: true, nodes: ["sg-sin-05"] },
    });

    const res = await sync.pushUsersToNode(node as any);
    expect(res.applied).toBe(true);

    const row = store.readNodeApplied("sg-sin-05");
    expect(store.appliedAccountCount(row)).toBe(2);
    expect(row?.confirmed?.users.xray.sort()).toEqual(["a1", "a2"]);
    expect(row?.confirmed?.accountIds.sort()).toEqual(["a1", "a2"]);
  });

  it("a failed push does NOT raise the pushed count to the assigned count", async () => {
    accounts = [xrayAcct("a1"), xrayAcct("a2")];
    kv.set(SCOPES_KEY, {
      a1: { restricted: true, nodes: ["sg-sin-05"] },
      a2: { restricted: true, nodes: ["sg-sin-05"] },
    });
    await sync.pushUsersToNode(node as any);
    expect(store.appliedAccountCount(store.readNodeApplied("sg-sin-05"))).toBe(2);

    // A third account is assigned, but the node is now unreachable.
    accounts = [xrayAcct("a1"), xrayAcct("a2"), xrayAcct("a3")];
    kv.set(SCOPES_KEY, {
      a1: { restricted: true, nodes: ["sg-sin-05"] },
      a2: { restricted: true, nodes: ["sg-sin-05"] },
      a3: { restricted: true, nodes: ["sg-sin-05"] },
    });
    applyFails = true;
    await sync.pushUsersToNode(node as any);

    const row = store.readNodeApplied("sg-sin-05");
    // Latest attempt is recorded as not applied…
    expect(row?.last.applied).toBe(false);
    // …and the confirmed set is still the last one the node really took.
    expect(store.appliedAccountCount(row)).toBe(2);
    expect(row?.confirmed?.users.xray.includes("a3")).toBe(false);
  });

  it("never counts an account the node never confirmed", async () => {
    accounts = [xrayAcct("a1")];
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: ["sg-sin-05"] } });
    applyFails = true;
    await sync.pushUsersToNode(node as any);

    const row = store.readNodeApplied("sg-sin-05");
    expect(row?.confirmed).toBeUndefined();
    expect(store.appliedAccountCount(row)).toBe(0);
  });
});

describe("hostless remote node", () => {
  it("never applies another node's accounts on the panel box", async () => {
    const remote = { id: "de-fra-09", uuid: "uuid-C", protocols: ["xray"], provisioned: true };
    kv.set(NODES_KEY, [remote]);
    accounts = [xrayAcct("a1")];
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: ["de-fra-09"] } });

    const res = await sync.pushUsersToNode(remote as any);
    expect(res.applied).toBe(false);
    expect(res.appliedLocally).toBe(false);
    expect(res.detail).toMatch(/no panel domain or IP/i);
    expect(store.appliedAccountCount(store.readNodeApplied("de-fra-09"))).toBe(0);
  });
});
