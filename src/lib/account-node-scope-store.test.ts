// Regression tests for the two-state node-scope model. See
// account-node-scope-store.ts for the full contract.
//
// Runs under bun test / vitest — same describe/it/expect surface. We fake
// window.localStorage on globalThis before importing the module so the
// module-level `typeof window` checks pick up our stub.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ── Minimal localStorage stub ──────────────────────────────────────────────
const { patch } = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock("./panel-kv", () => ({ kvPatch: patch }));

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
  (globalThis as any).window = { localStorage: storage };
  (globalThis as any).localStorage = storage; // node-purge reads this one
}

// Load AFTER the stub is installed so the module's `typeof window` checks pass.
let mod: typeof import("./account-node-scope-store");

beforeEach(async () => {
  installFakeStorage();
  // Clear the require cache so each test gets a fresh migration state.
  mod = (vi.resetModules(), await import("./account-node-scope-store"));
  mod.__resetMigrationForTests();
});

afterEach(() => {
  patch.mockReset();
  vi.unstubAllGlobals();
  delete (globalThis as any).window;
  delete (globalThis as any).localStorage;
});

// Helper: mimic what node-purge.ts does to grvpn.accountNodeScope.v1 when a
// node is deleted, so the tests exercise the real end-to-end path.
function simulateNodeDelete(nodeId: string) {
  const raw = window.localStorage.getItem("grvpn.accountNodeScope.v1");
  if (!raw) return;
  const v = JSON.parse(raw) as Record<string, any>;
  for (const key of Object.keys(v)) {
    const s = v[key];
    if (!s || typeof s !== "object") continue;
    if (Array.isArray(s.nodes) && s.nodes.includes(nodeId)) {
      s.nodes = s.nodes.filter((n: string) => n !== nodeId);
      // Deliberately NOT touching s.restricted — matches node-purge.ts.
    }
  }
  window.localStorage.setItem("grvpn.accountNodeScope.v1", JSON.stringify(v));
}

describe("account-node-scope-store", () => {
  it("never-scoped account is not allowed on any node", () => {
    // No entry at all for this account.
    expect(mod.scopeAllowsNode("alice", "node-A")).toBe(false);
    expect(mod.scopeAllowsNode("alice", "node-B")).toBe(false);

    // Explicitly saved without a restriction (e.g. admin saved other fields).
    mod.saveScope({ accountId: "bob", nodes: [], protoByNode: {} });
    expect(mod.scopeAllowsNode("bob", "node-A")).toBe(false);
    expect(mod.scopeAllowsNode("bob", "any-new-node")).toBe(false);
  });

  it("restricted account keeps a valid selection intact when only some nodes are deleted", () => {
    mod.saveScope({
      accountId: "alice",
      nodes: ["node-A", "node-B"],
      restricted: true,
      protoByNode: {},
    });
    simulateNodeDelete("node-A");
    const s = mod.getScope("alice");
    expect(s.restricted).toBe(true);
    expect(s.nodes).toEqual(["node-B"]);
    expect(mod.scopeAllowsNode("alice", "node-B")).toBe(true);
    expect(mod.scopeAllowsNode("alice", "node-A")).toBe(false);
    // A freshly added third node must NOT sneak in.
    expect(mod.scopeAllowsNode("alice", "node-C")).toBe(false);
  });

  it("restricted account whose only node is deleted stays restricted, not 'all nodes'", () => {
    // This is the core bug: alice restricted to [node-A], node-A goes away.
    mod.saveScope({
      accountId: "alice",
      nodes: ["node-A"],
      restricted: true,
      protoByNode: {},
    });
    simulateNodeDelete("node-A");
    const s = mod.getScope("alice");
    expect(s.restricted).toBe(true);
    expect(s.nodes).toEqual([]);
    // Admin later adds node-B. alice must NOT be silently allowed on it.
    expect(mod.scopeAllowsNode("alice", "node-B")).toBe(false);
    // She's not allowed on the old id either (it's gone).
    expect(mod.scopeAllowsNode("alice", "node-A")).toBe(false);
  });

  it("migrates pre-flag installs: non-empty nodes -> restricted: true", () => {
    // Simulate an install written before the `restricted` field existed.
    const legacy = {
      alice: { accountId: "alice", nodes: ["node-A"], protoByNode: {} },
      bob:   { accountId: "bob",   nodes: [],         protoByNode: {} }, // legacy unassigned account
    };
    window.localStorage.setItem("grvpn.accountNodeScope.v1", JSON.stringify(legacy));
    // First read triggers the migration.
    const alice = mod.getScope("alice");
    const bob = mod.getScope("bob");
    expect(alice.restricted).toBe(true);
    expect(alice.nodes).toEqual(["node-A"]);
    // Empty-nodes scopes remain unassigned after migration.
    expect(bob.restricted).toBeFalsy();
    expect(mod.scopeAllowsNode("bob", "any-node")).toBe(false);
    // And crucially: after migration, alice losing her only node keeps her
    // restricted rather than reverting to "all nodes".
    simulateNodeDelete("node-A");
    expect(mod.scopeAllowsNode("alice", "node-Z")).toBe(false);
  });

  it("saveScope auto-marks restricted when persisted with a non-empty list", () => {
    // Belt-and-braces: even if the UI forgets to pass restricted, the store
    // must not persist a scope where nodes.length > 0 AND restricted is falsy.
    mod.saveScope({ accountId: "carol", nodes: ["node-A"], protoByNode: {} });
    const s = mod.getScope("carol");
    expect(s.restricted).toBe(true);
  });
});

describe("account-node-scope-store · identity aliases", () => {
  const UUID = "0d6c1f4e-8f2a-4b6e-9a3c-7e5d2b1c0a99";
  const LOCAL_KEY = "grvpn.accountNodeScope.v1";

  it("finds a UUID-keyed assignment from the protocol-row id", () => {
    window.localStorage.setItem(
      LOCAL_KEY,
      JSON.stringify({ [UUID]: { accountId: UUID, nodes: ["node-A"], restricted: true, protoByNode: {} } }),
    );
    const account = { id: "vless-73967b74", accountUuid: UUID, uuid: "cred-uuid" };
    expect(mod.getScope(account).nodes).toEqual(["node-A"]);
    expect(mod.scopeAllowsNode(account, "node-A")).toBe(true);
    expect(mod.accountExplicitlyPicksNode(account, "node-A")).toBe(true);
  });

  it("a stale empty alias never shadows a real assignment", () => {
    window.localStorage.setItem(
      LOCAL_KEY,
      JSON.stringify({
        "vless-73967b74": { accountId: "vless-73967b74", nodes: [], restricted: true, protoByNode: {} },
        [UUID]: { accountId: UUID, nodes: ["node-B"], restricted: true, protoByNode: {} },
      }),
    );
    const account = { id: "vless-73967b74", accountUuid: UUID };
    expect(mod.getScope(account).nodes).toEqual(["node-B"]);
  });

  it("saving through one alias updates the stored row and drops the stale copy", () => {
    window.localStorage.setItem(
      LOCAL_KEY,
      JSON.stringify({ [UUID]: { accountId: UUID, nodes: ["node-A"], restricted: true, protoByNode: {} } }),
    );
    const account = { id: "vless-73967b74", accountUuid: UUID };
    void mod.saveScope(
      { accountId: "vless-73967b74", nodes: ["node-C"], restricted: true, protoByNode: {} },
      account,
    );
    const stored = JSON.parse(window.localStorage.getItem(LOCAL_KEY) ?? "{}");
    expect(stored[UUID].nodes).toEqual(["node-C"]);
    expect(stored["vless-73967b74"]).toBeUndefined();
    expect(mod.getScope(account).nodes).toEqual(["node-C"]);
  });
});

describe("account-node-scope-store · unprovisioned nodes", () => {
  it("unscoped account is not allowed on any node", async () => {
    const mod = (vi.resetModules(), await import("./account-node-scope-store"));
    expect(mod.scopeAllowsNode("bob", "new-node", { provisioned: false })).toBe(false);
    expect(mod.scopeAllowsNode("bob", "old-node", { provisioned: true })).toBe(false);
    expect(mod.scopeAllowsNode("bob", "old-node")).toBe(false);
  });

  it("explicitly scoped account still reaches an unprovisioned node", async () => {
    const mod = (vi.resetModules(), await import("./account-node-scope-store"));
    mod.saveScope({ accountId: "alice", nodes: ["new-node"], restricted: true, protoByNode: {} });
    expect(mod.scopeAllowsNode("alice", "new-node", { provisioned: false })).toBe(true);
  });
});

it("resends an identical assignment after its previous writes failed", async () => {
  const assignment = { accountId: "alice", nodes: ["node-A"], restricted: true, protoByNode: {} };
  patch.mockResolvedValue(null);
  await expect(mod.saveScope(assignment)).resolves.toBe(false);
  expect(mod.unconfirmedScopeIds().has("alice")).toBe(true);
  patch.mockImplementation(async (_key, entries) => entries);
  await expect(mod.saveScope(assignment)).resolves.toBe(true);
  expect(patch).toHaveBeenLastCalledWith("accountScopes.v1", { alice: expect.objectContaining(assignment) }, []);
  expect(mod.unconfirmedScopeIds().has("alice")).toBe(false);
});
