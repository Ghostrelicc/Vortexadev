// Server-side half of the account -> node delivery contract.
//
// buildNodeUserSet() (what the node receives) and pushUsersForAccount() (which
// nodes are selected as targets) must agree on ONE scope matcher. They didn't:
// target selection used `scope.nodes.includes(n.id)` while the builder was
// uuid-aware, so an account ticked by uuid was assigned in the UI and delivered
// to nobody.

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
const localApplies: any[] = [];
vi.mock("@/lib/fleet.server", () => ({
  internalAgentCall: () => ({}),
  readFleetUsage: () => ({}),
  agentFetch: async (_call: unknown, path: string, init?: { body?: string }) => {
    if (path === "/accounts") return accounts;
    if (path === "/nodes/local/apply") {
      localApplies.push(JSON.parse(init?.body ?? "{}"));
      return { ok: true };
    }
    return null;
  },
}));

let sync: typeof import("./node-sync.server");

const NODES_KEY = "panel:kv:nodes.v1";
const SCOPES_KEY = "panel:kv:accountScopes.v1";

// Hostless nodes take the "apply through the local agent" branch, which keeps
// the test off the network while exercising the same build + push path.
const nodeA = { id: "sg-sin-02", uuid: "uuid-A", protocols: ["xray", "ssh", "zivpn"], provisioned: true };
const nodeB = { id: "sg-sin-05", uuid: "uuid-B", protocols: [] as string[], provisioned: false };

const xrayAcct = (id: string, accountUuid?: string) => ({
  id,
  accountUuid,
  uuid: accountUuid,
  username: id,
  protocol: "vless",
  transports: ["ws"],
  status: "active",
});
const sshAcct = (id: string) => ({ id, username: id, protocol: "ssh", password: "pw", status: "active" });
const zivpnAcct = (id: string) => ({ id, username: id, protocol: "zivpn", password: "pw", status: "active" });

beforeEach(async () => {
  kv.clear();
  written.length = 0;
  localApplies.length = 0;
  accounts = [];
  vi.resetModules();
  sync = await import("./node-sync.server");
  kv.set(NODES_KEY, [nodeA, nodeB]);
});

const names = (list: Array<Record<string, unknown>>) => list.map((u) => String(u.username));

describe("buildNodeUserSet", () => {
  it("delivers an account explicitly assigned to a brand-new node (label key)", async () => {
    accounts = [xrayAcct("acct-new")];
    kv.set(SCOPES_KEY, { "acct-new": { restricted: true, nodes: ["sg-sin-05"] } });
    const set = await sync.buildNodeUserSet(nodeB);
    expect(names(set.xray)).toEqual(["acct-new"]);
  });

  it("delivers an account explicitly assigned by uuid", async () => {
    accounts = [xrayAcct("acct-new")];
    kv.set(SCOPES_KEY, { "acct-new": { restricted: true, nodes: ["uuid-B"] } });
    const set = await sync.buildNodeUserSet(nodeB);
    expect(names(set.xray)).toEqual(["acct-new"]);
  });

  it("delivers a protocol row whose scope is stored under the account UUID", async () => {
    accounts = [xrayAcct("vless-row-1", "account-uuid-1")];
    kv.set(SCOPES_KEY, { "account-uuid-1": { restricted: true, nodes: ["uuid-B"] } });
    const set = await sync.buildNodeUserSet(nodeB);
    expect(names(set.xray)).toEqual(["vless-row-1"]);
  });

  it("resolves a saved account scope when the account identity casing changed", async () => {
    accounts = [xrayAcct("vless-abc123")];
    kv.set(SCOPES_KEY, { " VLESS-AbC123 ": { restricted: true, nodes: ["uuid-B"] } });
    const set = await sync.buildNodeUserSet(nodeB);
    expect(names(set.xray)).toEqual(["vless-abc123"]);
  });

  it("prefers the row-id scope just saved by the UI over a stale UUID alias", async () => {
    const localNode = {
      id: "local-01",
      uuid: "uuid-local",
      isMaster: false,
      protocols: ["ssh", "xray", "zivpn"],
      provisioned: false,
    };
    accounts = [{ ...sshAcct("ssh-row-1"), accountUuid: "account-uuid-1", uuid: "account-uuid-1" }];
    kv.set(SCOPES_KEY, {
      // Old canonical entry says another node; the account form has since
      // checked local-01 and persisted the current row-id entry.
      "account-uuid-1": { restricted: true, nodes: ["sg-sin-05"] },
      "ssh-row-1": { restricted: true, nodes: ["local-01"] },
    });
    const set = await sync.buildNodeUserSet(localNode);
    expect(names(set.ssh)).toEqual(["ssh-row-1"]);
  });

  it("does not let a stale empty row-id scope hide a UUID assignment", async () => {
    const localNode = {
      id: "local-01", uuid: "uuid-local", isMaster: false,
      protocols: ["ssh", "xray", "zivpn"], provisioned: true,
    };
    accounts = [{ ...sshAcct("ssh-row-1"), accountUuid: "account-uuid-1", uuid: "account-uuid-1" }];
    kv.set(SCOPES_KEY, {
      "ssh-row-1": { restricted: true, nodes: [] },
      "account-uuid-1": { restricted: true, nodes: ["local-01"] },
    });
    expect(names((await sync.buildNodeUserSet(localNode)).ssh)).toEqual(["ssh-row-1"]);
  });

  it("does NOT deliver an unrelated restricted account to the new node", async () => {
    accounts = [xrayAcct("mine"), xrayAcct("theirs")];
    kv.set(SCOPES_KEY, {
      mine: { restricted: true, nodes: ["sg-sin-05"] },
      theirs: { restricted: true, nodes: ["sg-sin-02"] },
    });
    expect(names((await sync.buildNodeUserSet(nodeB)).xray)).toEqual(["mine"]);
    expect(names((await sync.buildNodeUserSet(nodeA)).xray)).toEqual(["theirs"]);
  });

  it("never copies an unscoped account to a remote node", async () => {
    accounts = [xrayAcct("assigned"), xrayAcct("unscoped")];
    kv.set(SCOPES_KEY, { assigned: { restricted: true, nodes: ["sg-sin-05"] } });
    expect(names((await sync.buildNodeUserSet(nodeB)).xray)).toEqual(["assigned"]);
    // Provisioning the node does not widen the assignment.
    const openB = { ...nodeB, provisioned: true, protocols: ["xray"] };
    expect(names((await sync.buildNodeUserSet(openB)).xray)).toEqual(["assigned"]);
  });

  it("delivers a plan account to its selected node and respects a later account assignment", async () => {
    accounts = [{ ...xrayAcct("customer"), planNodeIds: ["uuid-B"] }];
    expect(names((await sync.buildNodeUserSet(nodeB)).xray)).toEqual(["customer"]);
    expect(names((await sync.buildNodeUserSet(nodeA)).xray)).toEqual([]);
    kv.set(SCOPES_KEY, { customer: { restricted: true, nodes: ["sg-sin-02"] } });
    expect(names((await sync.buildNodeUserSet(nodeA)).xray)).toEqual(["customer"]);
    expect(names((await sync.buildNodeUserSet(nodeB)).xray)).toEqual([]);
  });

  it("delivers ssh and zivpn accounts to an explicitly assigned node", async () => {
    accounts = [sshAcct("s1"), zivpnAcct("z1"), xrayAcct("x1")];
    kv.set(SCOPES_KEY, {
      s1: { restricted: true, nodes: ["sg-sin-05"] },
      z1: { restricted: true, nodes: ["uuid-B"] },
      x1: { restricted: true, nodes: ["sg-sin-05"] },
    });
    const set = await sync.buildNodeUserSet(nodeB);
    expect(names(set.ssh)).toEqual(["s1"]);
    expect(names(set.zivpn)).toEqual(["z1"]);
    expect(names(set.xray)).toEqual(["x1"]);
  });

  it("supports many accounts on one node and many nodes on one account", async () => {
    accounts = [xrayAcct("a1"), xrayAcct("a2"), xrayAcct("a3")];
    kv.set(SCOPES_KEY, {
      a1: { restricted: true, nodes: ["sg-sin-05"] },
      a2: { restricted: true, nodes: ["uuid-B"] },
      a3: { restricted: true, nodes: ["sg-sin-02", "uuid-B"] },
    });
    expect(names((await sync.buildNodeUserSet(nodeB)).xray).sort()).toEqual(["a1", "a2", "a3"]);
    expect(names((await sync.buildNodeUserSet(nodeA)).xray)).toEqual(["a3"]);
  });

  it("removing the assignment removes the account on the next sync", async () => {
    accounts = [xrayAcct("a1")];
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: ["sg-sin-05"] } });
    expect(names((await sync.buildNodeUserSet(nodeB)).xray)).toEqual(["a1"]);
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: [] } });
    expect((await sync.buildNodeUserSet(nodeB)).xray).toEqual([]);
  });
});

describe("pushUsersForAccount target selection", () => {
  it("selects the node ticked by label", async () => {
    accounts = [xrayAcct("a1")];
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: ["sg-sin-05"] } });
    const res = await sync.pushUsersForAccount("a1");
    expect(res.map((r) => r.nodeId)).toEqual(["sg-sin-05"]);
    expect(res[0].counts.xray).toBe(1);
  });

  it("selects the node ticked by uuid (regression: used to select nothing)", async () => {
    accounts = [xrayAcct("a1")];
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: ["uuid-B"] } });
    const res = await sync.pushUsersForAccount("a1");
    expect(res.map((r) => r.nodeId)).toEqual(["sg-sin-05"]);
    expect(res[0].counts.xray).toBe(1);
  });

  it("resolves an account UUID keyed scope when called with a protocol row id", async () => {
    accounts = [xrayAcct("vless-row-1", "account-uuid-1")];
    kv.set(SCOPES_KEY, { "account-uuid-1": { restricted: true, nodes: ["uuid-B"] } });
    const res = await sync.pushUsersForAccount("vless-row-1");
    expect(res.map((r) => r.nodeId)).toEqual(["sg-sin-05"]);
    expect(res[0].counts.xray).toBe(1);
  });

  it("resolves a protocol row when called with its account UUID", async () => {
    accounts = [xrayAcct("vless-row-1", "account-uuid-1")];
    kv.set(SCOPES_KEY, { "account-uuid-1": { restricted: true, nodes: ["uuid-B"] } });
    const res = await sync.pushUsersForAccount("account-uuid-1");
    expect(res.map((r) => r.nodeId)).toEqual(["sg-sin-05"]);
    expect(res[0].counts.xray).toBe(1);
  });

  it("pushes to the node checked in the UI when a stale UUID scope also exists", async () => {
    const localNode = {
      id: "local-01",
      uuid: "uuid-local",
      isMaster: false,
      protocols: ["ssh", "xray", "zivpn"],
      provisioned: false,
    };
    kv.set(NODES_KEY, [localNode, nodeB]);
    accounts = [{ ...sshAcct("ssh-row-1"), accountUuid: "account-uuid-1", uuid: "account-uuid-1" }];
    kv.set(SCOPES_KEY, {
      "account-uuid-1": { restricted: true, nodes: ["sg-sin-05"] },
      "ssh-row-1": { restricted: true, nodes: ["local-01"] },
    });
    const res = await sync.pushUsersForAccount("account-uuid-1");
    expect(res.map((r) => r.nodeId)).toEqual(["local-01"]);
    expect(res[0].counts.ssh).toBe(1);
  });

  it("touches only the assigned node when several nodes exist", async () => {
    accounts = [xrayAcct("a1")];
    const localNode = { id: "local-01", uuid: "uuid-local", protocols: ["xray"], provisioned: true };
    kv.set(NODES_KEY, [nodeA, nodeB, localNode]);
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: ["local-01"] } });
    written.length = 0;
    const res = await sync.pushUsersForAccount("a1");
    expect(res.map((r) => r.nodeId)).toEqual(["local-01"]);
    expect([...new Set(written.map((w) => w.nodeId))]).toEqual(["local-01"]);
  });

  it("does not push an unscoped account to any node", async () => {

    accounts = [xrayAcct("a1")];
    kv.set(SCOPES_KEY, {});
    const localNode = { id: "local-01", uuid: "uuid-local", protocols: ["xray"], provisioned: false };
    kv.set(NODES_KEY, [nodeA, nodeB, localNode]);
    const res = await sync.pushUsersForAccount("a1");
    expect(res).toEqual([]);
  });

  it("the pushed set is what the node actually receives (mirror + apply)", async () => {
    // Uses the panel box: a hostless REMOTE node no longer applies locally, so
    // it cannot be used to observe the applied set.
    accounts = [xrayAcct("a1")];
    const localNode = { id: "local-01", uuid: "uuid-local", protocols: ["xray"], provisioned: true };
    kv.set(NODES_KEY, [nodeA, nodeB, localNode]);
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: ["uuid-local"] } });
    await sync.pushUsersForAccount("a1");
    expect(written.at(-1)?.nodeId).toBe("local-01");
    expect(names(written.at(-1)?.set.xray)).toEqual(["a1"]);
    expect(names(localApplies.at(-1).xray)).toEqual(["a1"]);
  });

  it("scope written just before the push is the one the push reads", async () => {
    // Mirrors the fixed UI ordering: persist, then push.
    accounts = [xrayAcct("a1")];
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: ["sg-sin-02"] } });
    kv.set(SCOPES_KEY, { a1: { restricted: true, nodes: ["sg-sin-05"] } });
    const res = await sync.pushUsersForAccount("a1");
    expect(res.map((r) => r.nodeId)).toEqual(["sg-sin-05"]);
  });
});

describe("empty new-node delivery", () => {
  it("treats a node with no assigned accounts as ready instead of a failed push", async () => {
    accounts = [xrayAcct("assigned-elsewhere")];
    kv.set(SCOPES_KEY, { "assigned-elsewhere": { restricted: true, nodes: ["uuid-A"] } });

    const result = await sync.pushUsersToNode(nodeB);

    expect(result).toMatchObject({
      nodeId: "sg-sin-05",
      ok: true,
      mirrored: true,
      applied: true,
      counts: { xray: 0, ssh: 0, zivpn: 0 },
    });
    expect(result.detail).toMatch(/no accounts assigned/i);
    expect(localApplies).toHaveLength(0);
  });
});

describe("node identity resolution", () => {
  it("resolves a node by uuid or by label", () => {
    expect(sync.findSyncNode("uuid-B")?.id).toBe("sg-sin-05");
    expect(sync.findSyncNode("sg-sin-05")?.uuid).toBe("uuid-B");
  });

  it("adopts a brand-new node whose registry mirror has not landed yet", () => {
    const adopted = sync.upsertSyncNode({ id: "sg-sin-09", uuid: "uuid-C", protocols: ["xray"] });
    expect(adopted?.id).toBe("sg-sin-09");
    expect(sync.findSyncNode("uuid-C")?.id).toBe("sg-sin-09");
  });

  it("always recognizes the installer-owned local node", () => {
    expect(sync.isLocalPanelNode({ id: "local-01", isMaster: false })).toBe(true);
    expect(sync.isLocalPanelNode({ id: " LOCAL-01 ", isMaster: false })).toBe(true);
    expect(sync.isLocalPanelNode({ id: "sg-sin-02", isMaster: true })).toBe(true);
    expect(sync.isLocalPanelNode({ id: "sg-sin-02", isMaster: false })).toBe(false);
  });
});

describe("local node delivery", () => {
  it("applies explicitly assigned users directly to local-01 even when its stale registry row is not provisioned", async () => {
    const localNode = {
      id: "local-01",
      uuid: "uuid-local",
      isMaster: false,
      panelDomain: "panel.example.test",
      ip: "203.0.113.10",
      protocols: ["xray", "ssh", "zivpn"],
      provisioned: false,
    };
    kv.set(NODES_KEY, [localNode]);
    accounts = [sshAcct("ssh-local")];
    kv.set(SCOPES_KEY, { "ssh-local": { restricted: true, nodes: ["local-01"] } });

    const results = await sync.pushUsersForAccount("ssh-local");

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      nodeId: "local-01",
      ok: true,
      applied: true,
      counts: { xray: 0, ssh: 1, zivpn: 0 },
    });
    expect(results[0].detail).toMatch(/applied locally/i);
    expect(localApplies).toHaveLength(1);
    expect(names(localApplies[0].ssh)).toEqual(["ssh-local"]);
  });

  it("does not let stale local protocol metadata discard SSH and ZiVPN users", async () => {
    const localNode = {
      id: " Local-01 ",
      uuid: "uuid-local",
      isMaster: false,
      panelDomain: "panel.example.test",
      ip: "203.0.113.10",
      protocols: ["xray"],
      provisioned: false,
    };
    kv.set(NODES_KEY, [localNode]);
    accounts = [sshAcct("ssh-local"), zivpnAcct("zivpn-local")];
    kv.set(SCOPES_KEY, {
      "ssh-local": { restricted: true, nodes: ["local-01"] },
      "zivpn-local": { restricted: true, nodes: ["local-01"] },
    });

    const results = await sync.pushUsersForAccount("ssh-local");

    expect(results).toHaveLength(1);
    expect(results[0].counts).toEqual({ xray: 0, ssh: 1, zivpn: 1 });
    expect(names(localApplies[0].ssh)).toEqual(["ssh-local"]);
    expect(names(localApplies[0].zivpn)).toEqual(["zivpn-local"]);
  });
});

describe("wipe protection", () => {
  it("refuses a push that would clear a node holding users", async () => {
    accounts = [xrayAcct("acct-1")];
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: ["uuid-A"] } });
    const first = await sync.pushUsersToNode(nodeA as never);
    expect(first.counts.xray).toBe(1);

    // State glitch: the scope entry is orphaned and the node stops accepting
    // unscoped accounts, so the builder now yields nothing.
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: ["uuid-Z"] } });
    const applies = localApplies.length;
    const second = await sync.pushUsersToNode(nodeA as never);
    expect(second.ok).toBe(false);
    expect(second.applied).toBe(false);
    expect(second.detail).toMatch(/refused to wipe/i);
    // Nothing was mirrored and nothing reached the node.
    expect(localApplies.length).toBe(applies);
  });

  it("still allows a deliberate empty push from the account path", async () => {
    accounts = [xrayAcct("acct-1")];
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: ["uuid-A"] } });
    await sync.pushUsersToNode(nodeA as never);

    // Unassigned from every node: the account path may legitimately empty it.
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: [] } });
    const results = await sync.pushUsersForAccount("acct-1");
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.some((r) => /refused to wipe/i.test(r.detail))).toBe(false);
  });

  it("reports an unassigned-account hold as fixable, not as a failed delivery", async () => {
    accounts = [xrayAcct("acct-1")];
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: ["uuid-A"] } });
    await sync.pushUsersToNode(nodeA as never);

    // The account lost its scope entry entirely: it now belongs to no node.
    kv.set(SCOPES_KEY, {});
    const held = await sync.pushUsersToNode(nodeA as never);
    expect(held.ok).toBe(false);
    expect(held.held).toBe(true);
    expect(held.needsAssignment).toBe(true);
    expect(held.unassigned).toContain("acct-1");
    expect(held.detail).toMatch(/not assigned to any node/i);
  });

  it("adopting unassigned accounts onto the node makes the next push deliver them", async () => {
    accounts = [xrayAcct("acct-1")];
    kv.set(SCOPES_KEY, {});

    const { assigned } = await sync.adoptUnassignedAccounts(nodeA as never);
    expect(assigned).toEqual(["acct-1"]);

    const after = await sync.pushUsersToNode(nodeA as never);
    expect(after.counts.xray).toBe(1);
  });

  it("adoption never widens an account that is already assigned elsewhere", async () => {
    accounts = [xrayAcct("acct-1")];
    kv.set(SCOPES_KEY, { "acct-1": { restricted: true, nodes: ["uuid-B"] } });

    const { assigned } = await sync.adoptUnassignedAccounts(nodeA as never);
    expect(assigned).toEqual([]);
    const saved = kv.get(SCOPES_KEY) as Record<string, { nodes?: string[] }>;
    expect(saved["acct-1"].nodes).toEqual(["uuid-B"]);
  });
});

describe("assignment handoff", () => {
  it("uses and durably mirrors the assignment carried by the push request", async () => {
    accounts = [xrayAcct("acct-1", "account-uuid-1")];
    kv.set(SCOPES_KEY, {});

    const results = await sync.pushUsersForAccount("acct-1", undefined, {
      restricted: true,
      nodes: ["uuid-A", "uuid-B"],
    });

    expect(results).toHaveLength(2);
    expect(results.every((result) => result.counts.xray === 1)).toBe(true);
    const saved = kv.get(SCOPES_KEY) as Record<string, { nodes?: string[] }>;
    expect(saved["acct-1"].nodes).toEqual(["uuid-A", "uuid-B"]);
    expect(saved["account-uuid-1"].nodes).toEqual(["uuid-A", "uuid-B"]);
  });
});

describe("WireGuard delivery", () => {
  const PUB = "A".repeat(43) + "=";
  const wgAcct = (id: string, extra: Record<string, unknown> = {}) => ({
    id, username: id, protocol: "wireguard", password: "pw", status: "active",
    wgPublicKey: PUB, wgIndex: 7, wgPrivateKey: "must-never-leave", speedDnKbps: 4000, quotaGb: 5,
    ...extra,
  });

  it("delivers an assigned WireGuard account with its public key, slot and limits", async () => {
    accounts = [wgAcct("w1")];
    kv.set(SCOPES_KEY, { w1: { restricted: true, nodes: ["sg-sin-05"] } });
    const set = await sync.buildNodeUserSet(nodeB);
    expect(names(set.wireguard ?? [])).toEqual(["w1"]);
    const peer = (set.wireguard ?? [])[0];
    expect(peer.publicKey).toBe(PUB);
    expect(peer.wgIndex).toBe(7);
    expect(peer.speedDnKbps).toBe(4000);
    expect(peer.quotaGb).toBe(5);
    expect(set.xray).toEqual([]);
  });

  it("never sends the client private key to a node", async () => {
    accounts = [wgAcct("w1")];
    kv.set(SCOPES_KEY, { w1: { restricted: true, nodes: ["sg-sin-05"] } });
    const set = await sync.buildNodeUserSet(nodeB);
    expect(JSON.stringify(set)).not.toContain("must-never-leave");
  });

  it("does not deliver a WireGuard account to a node it is not assigned to", async () => {
    accounts = [wgAcct("w1")];
    kv.set(SCOPES_KEY, { w1: { restricted: true, nodes: ["sg-sin-02"] } });
    const set = await sync.buildNodeUserSet(nodeB);
    expect(set.wireguard ?? []).toEqual([]);
  });

  it("skips a WireGuard account that has no key yet", async () => {
    accounts = [wgAcct("w1", { wgPublicKey: "", wgIndex: 0 })];
    kv.set(SCOPES_KEY, { w1: { restricted: true, nodes: ["sg-sin-05"] } });
    const set = await sync.buildNodeUserSet(nodeB);
    expect(set.wireguard ?? []).toEqual([]);
  });

  it("tells the node which flavour each account uses", async () => {
    accounts = [wgAcct("w1"), wgAcct("a1", { protocol: "amneziawg", wgIndex: 8, wgPublicKey: "B".repeat(43) + "=" })];
    kv.set(SCOPES_KEY, {
      w1: { restricted: true, nodes: ["sg-sin-05"] },
      a1: { restricted: true, nodes: ["sg-sin-05"] },
    });
    const set = await sync.buildNodeUserSet(nodeB);
    const byName = Object.fromEntries((set.wireguard ?? []).map((p) => [String(p.username), p]));
    expect(byName.w1.kind).toBe("wg");
    expect(byName.a1.kind).toBe("awg");
    expect(byName.a1.protocol).toBe("amneziawg");
  });
});
