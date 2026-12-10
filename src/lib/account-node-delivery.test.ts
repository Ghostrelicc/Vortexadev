// Regression tests for the account -> node assignment -> delivery path.
//
// The bug these lock down: an account explicitly assigned to a node still
// reached the node with "xray 0 · ssh 0 · zivpn 0 / 0 accounts scoped to this
// node". Two independent causes:
//
//   1. the scope was mirrored to the panel fire-and-forget, and the push that
//      followed made the server rebuild the user set from the PREVIOUS scope;
//   2. target selection (`pushUsersForAccount`) matched `scope.nodes` against
//      `node.id` only, while the user-set builder was uuid-aware — so a node
//      ticked by uuid was never even selected as a push target.
//
// Everything here goes through the shared matcher in account-scope-match.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  scopeAllowsNodeRef,
  scopeExplicitlyPicksNode,
  scopeListMatchesNode,
} from "./account-scope-match";

// ── Shared matcher ──────────────────────────────────────────────────────────
describe("account-scope-match (canonical matcher)", () => {
  const byLabel = { restricted: true, nodes: ["sg-sin-05"] };
  const byUuid = { restricted: true, nodes: ["11111111-2222-3333-4444-555555555555"] };
  const node = { id: "sg-sin-05", uuid: "11111111-2222-3333-4444-555555555555", provisioned: false };
  const other = { id: "sg-sin-02", uuid: "99999999-2222-3333-4444-555555555555", provisioned: true };

  it("matches an explicitly assigned node by label", () => {
    expect(scopeListMatchesNode(byLabel.nodes, node)).toBe(true);
    expect(scopeAllowsNodeRef(byLabel, node)).toBe(true);
  });

  it("matches an explicitly assigned node by uuid", () => {
    expect(scopeListMatchesNode(byUuid.nodes, node)).toBe(true);
    expect(scopeAllowsNodeRef(byUuid, node)).toBe(true);
  });

  it("a restricted account never leaks to an unassigned node", () => {
    expect(scopeAllowsNodeRef(byLabel, other)).toBe(false);
    expect(scopeAllowsNodeRef(byUuid, other)).toBe(false);
  });

  it("restricted with an empty list means zero nodes, not all nodes", () => {
    expect(scopeAllowsNodeRef({ restricted: true, nodes: [] }, node)).toBe(false);
  });

  it("unscoped accounts are not allowed on any node", () => {
    expect(scopeAllowsNodeRef(undefined, other)).toBe(false);
    expect(scopeAllowsNodeRef({ restricted: false }, node)).toBe(false);
    expect(scopeAllowsNodeRef(undefined, { id: "local-01", provisioned: false })).toBe(false);
  });

  it("an explicit tick is explicit whichever identifier was stored", () => {
    expect(scopeExplicitlyPicksNode(byLabel, node)).toBe(true);
    expect(scopeExplicitlyPicksNode(byUuid, node)).toBe(true);
    expect(scopeExplicitlyPicksNode({ restricted: false, nodes: ["sg-sin-05"] }, node)).toBe(false);
  });

  it("normalizes a local node label retained with old casing or whitespace", () => {
    expect(
      scopeExplicitlyPicksNode(
        { restricted: true, nodes: ["local-01"] },
        { id: " Local-01 ", provisioned: false },
      ),
    ).toBe(true);
  });
});

// ── Browser store: awaitable + ordered persistence ──────────────────────────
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
  (globalThis as any).localStorage = storage;
}

/** Server-side KV double with a controllable write latency. */
const serverKv = {
  value: null as unknown,
  puts: [] as unknown[],
  delayMs: 0,
  reachable: true,
};

vi.mock("./panel-kv", () => ({
  kvGet: async () => serverKv.value,
  kvGetStatus: async () => ({ reachable: serverKv.reachable, value: serverKv.value }),
  kvPut: async (_k: string, v: unknown) => {
    const delay = serverKv.delayMs;
    if (delay) await new Promise((r) => setTimeout(r, delay));
    serverKv.puts.push(JSON.parse(JSON.stringify(v)));
    serverKv.value = JSON.parse(JSON.stringify(v));
    return true;
  },
  kvPatch: async (_k: string, patch: Record<string, unknown>, remove: string[] = []) => {
    const delay = serverKv.delayMs;
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (!serverKv.reachable) return null;
    const base = { ...((serverKv.value as Record<string, unknown>) ?? {}) };
    for (const k of remove) delete base[k];
    Object.assign(base, JSON.parse(JSON.stringify(patch)));
    serverKv.puts.push(JSON.parse(JSON.stringify(base)));
    serverKv.value = base;
    return base;
  },
}));

vi.mock("@/lib/nodes-store", () => ({ markNodesProvisioned: () => [] }));

let store: typeof import("./account-node-scope-store");

describe("scope persistence is authoritative and ordered", () => {
  beforeEach(async () => {
    installFakeStorage();
    serverKv.value = null;
    serverKv.puts = [];
    serverKv.delayMs = 0;
    serverKv.reachable = true;
    vi.resetModules();
    store = await import("./account-node-scope-store");
    store.__resetMigrationForTests();
  });

  afterEach(() => {
    delete (globalThis as any).window;
    delete (globalThis as any).localStorage;
  });

  it("saveScope resolves only after the server has the scope (no push can race it)", async () => {
    serverKv.delayMs = 25;
    const p = store.saveScope({
      accountId: "acct-1",
      nodes: ["sg-sin-05"],
      restricted: true,
      protoByNode: {},
    });
    // Before awaiting, the server still holds nothing — this is exactly the
    // window in which the old code fired push-users.
    expect(serverKv.value).toBeNull();
    await p;
    const stored = serverKv.value as Record<string, any>;
    expect(stored["acct-1"].nodes).toEqual(["sg-sin-05"]);
    expect(stored["acct-1"].restricted).toBe(true);
    expect(store.scopePersistPending()).toBe(0);
  });

  it("rapid consecutive changes end on the newest assignment (no stale overwrite)", async () => {
    serverKv.delayMs = 20;
    const first = store.saveScope({
      accountId: "acct-1", nodes: ["node-1"], restricted: true, protoByNode: {},
    });
    const second = store.saveScope({
      accountId: "acct-1", nodes: ["node-2"], restricted: true, protoByNode: {},
    });
    await Promise.all([first, second]);
    await store.whenScopesPersisted();
    expect((serverKv.value as any)["acct-1"].nodes).toEqual(["node-2"]);
    // The superseded write must never reach the wire after the newer one.
    expect(serverKv.puts.at(-1)).toMatchObject({ "acct-1": { nodes: ["node-2"] } });
  });

  it("keeps existing accounts when a new account is assigned to a new node", async () => {
    await store.saveScope({ accountId: "old", nodes: ["sg-sin-02"], restricted: true, protoByNode: {} });
    await store.saveScope({ accountId: "new", nodes: ["sg-sin-05"], restricted: true, protoByNode: {} });
    const v = serverKv.value as Record<string, any>;
    expect(v.old.nodes).toEqual(["sg-sin-02"]);
    expect(v.new.nodes).toEqual(["sg-sin-05"]);
  });

  it("removing an assignment is persisted too", async () => {
    await store.saveScope({ accountId: "acct-1", nodes: ["node-1"], restricted: true, protoByNode: {} });
    await store.saveScope({ accountId: "acct-1", nodes: [], restricted: true, protoByNode: {} });
    expect((serverKv.value as any)["acct-1"].nodes).toEqual([]);
    expect(store.scopeAllowsNode("acct-1", "node-1", { id: "node-1", provisioned: true })).toBe(false);
  });

  it("scopeAllowsNode matches whichever identifier the UI stored", async () => {
    await store.saveScope({ accountId: "u", nodes: ["uuid-abc"], restricted: true, protoByNode: {} });
    expect(store.scopeAllowsNode("u", "sg-sin-05", { uuid: "uuid-abc", provisioned: false })).toBe(true);
    expect(store.scopeAllowsNode("u", "sg-sin-05", { uuid: "uuid-zzz", provisioned: true })).toBe(false);
    await store.saveScope({ accountId: "l", nodes: ["sg-sin-05"], restricted: true, protoByNode: {} });
    expect(store.scopeAllowsNode("l", "sg-sin-05", { uuid: "uuid-abc", provisioned: false })).toBe(true);
  });

  it("resolves and canonicalizes account keys regardless of case or whitespace", async () => {
    await store.saveScope({ accountId: " VLESS-AbC123 ", nodes: ["local-01"], restricted: true, protoByNode: {} });
    expect(store.getScope("vless-abc123").nodes).toEqual(["local-01"]);
    expect(Object.keys(serverKv.value as Record<string, unknown>)).toEqual(["vless-abc123"]);
  });
});

// ── The mass-unassignment bug ───────────────────────────────────────────────
// The scope map is mirrored as ONE blob, so a tab that writes its own snapshot
// deletes every account it does not happen to know about. A browser with fresh
// storage (or a hydration read that timed out) was enough to strip the node
// assignment off every other account — exactly the "account has no assigned
// node" state the node page reported.
describe("a scope write never drops other accounts", () => {
  beforeEach(async () => {
    installFakeStorage();
    serverKv.value = null;
    serverKv.puts = [];
    serverKv.delayMs = 0;
    serverKv.reachable = true;
    vi.resetModules();
    store = await import("./account-node-scope-store");
    store.__resetMigrationForTests();
  });

  afterEach(() => {
    delete (globalThis as any).window;
    delete (globalThis as any).localStorage;
  });

  it("merges onto the panel's map instead of replacing it", async () => {
    // Another admin already assigned this account; this browser has never seen it.
    serverKv.value = { "acct-old": { accountId: "acct-old", nodes: ["sg-sin-02"], restricted: true } };

    await store.saveScope({ accountId: "acct-new", nodes: ["local-01"], restricted: true, protoByNode: {} });

    const saved = serverKv.value as Record<string, any>;
    expect(saved["acct-new"].nodes).toEqual(["local-01"]);
    expect(saved["acct-old"].nodes).toEqual(["sg-sin-02"]);
  });

  it("refuses to write when the panel's current map cannot be read", async () => {
    serverKv.value = { "acct-old": { accountId: "acct-old", nodes: ["sg-sin-02"], restricted: true } };
    serverKv.reachable = false;

    const ok = await store.saveScope({ accountId: "acct-new", nodes: ["local-01"], restricted: true, protoByNode: {} });

    expect(ok).toBe(false);
    expect(serverKv.puts).toHaveLength(0);
    expect((serverKv.value as any)["acct-old"].nodes).toEqual(["sg-sin-02"]);
  });

  it("clearScope still removes exactly one account from the panel's map", async () => {
    serverKv.value = {
      "acct-old": { accountId: "acct-old", nodes: ["sg-sin-02"], restricted: true },
      "acct-gone": { accountId: "acct-gone", nodes: ["local-01"], restricted: true },
    };
    await store.clearScope("acct-gone");
    const saved = serverKv.value as Record<string, any>;
    expect(saved["acct-gone"]).toBeUndefined();
    expect(saved["acct-old"].nodes).toEqual(["sg-sin-02"]);
  });
});
