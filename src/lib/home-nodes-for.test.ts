// Regression tests for homeNodesFor() — the shared attribution helper that
// replaced five inlined `allowed.length ? allowed : [masterId]` copies. The
// three-way decision (unscoped -> [], scoped-live -> those nodes, orphan
// -> []) is the whole point; if any case regresses the node-scope-widening
// bug creeps back in through the presence / online-count paths.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

let mod: typeof import("./account-node-scope-store");

beforeEach(async () => {
  installFakeStorage();
  mod = (vi.resetModules(), await import("./account-node-scope-store"));
  mod.__resetMigrationForTests();
});

afterEach(() => {
  delete (globalThis as any).window;
  delete (globalThis as any).localStorage;
});

const MASTER = "master";
const AVAILABLE = new Set(["master", "node-A", "node-B"]);

describe("homeNodesFor", () => {
  it("never-scoped account has no home", () => {
    expect(mod.homeNodesFor("alice", AVAILABLE, MASTER)).toEqual([]);
  });

  it("restricted account with live scoped nodes homes to those nodes", () => {
    mod.saveScope({
      accountId: "alice",
      nodes: ["node-A", "node-B"],
      restricted: true,
      protoByNode: {},
    });
    expect(mod.homeNodesFor("alice", AVAILABLE, MASTER)).toEqual(["node-A", "node-B"]);
  });

  it("restricted account intersects with currently-available nodes", () => {
    mod.saveScope({
      accountId: "alice",
      nodes: ["node-A", "gone"],
      restricted: true,
      protoByNode: {},
    });
    expect(mod.homeNodesFor("alice", AVAILABLE, MASTER)).toEqual(["node-A"]);
  });

  it("orphan (restricted, all scoped nodes deleted) returns [] — NOT master", () => {
    // This is the whole point of the fix: previously this case collapsed to
    // [masterId] and silently credited sessions to master even though the
    // admin never granted master access.
    mod.saveScope({
      accountId: "alice",
      nodes: [],
      restricted: true,
      protoByNode: {},
    });
    expect(mod.homeNodesFor("alice", AVAILABLE, MASTER)).toEqual([]);
  });

  it("orphan also returns [] when scoped nodes exist but none are in availableIds", () => {
    mod.saveScope({
      accountId: "alice",
      nodes: ["gone-1", "gone-2"],
      restricted: true,
      protoByNode: {},
    });
    expect(mod.homeNodesFor("alice", AVAILABLE, MASTER)).toEqual([]);
  });

  it("dashboard online-count semantics: orphaned session no longer counted as online-via-master", () => {
    // Reproduces the _authed.index.tsx onlineSessions logic: a live session
    // from an explicitly-restricted-but-orphaned account must not tick the
    // online count just because master is up.
    mod.saveScope({
      accountId: "orphan",
      nodes: [],
      restricted: true,
      protoByNode: {},
    });
    const onlineIds = new Set([MASTER]); // master is up
    const homes = mod.homeNodesFor("orphan", AVAILABLE, MASTER);
    const counted = homes.length > 0 && homes.some((h) => onlineIds.has(h));
    expect(counted).toBe(false);

    // An unscoped account is unassigned and is never attributed to master.
    const homes2 = mod.homeNodesFor("normal", AVAILABLE, MASTER);
    expect(homes2.length > 0 && homes2.some((h) => onlineIds.has(h))).toBe(false);
  });
});
