// One account a node could not create must not leave every other pushed
// account stuck on "not confirmed".

import { beforeEach, describe, expect, it, vi } from "vitest";

const kv = new Map<string, unknown>();
vi.mock("@/lib/panel-store.server", () => ({
  kvGet: (k: string) => kv.get(k) ?? null,
  kvPut: (k: string, v: unknown) => { kv.set(k, v); return true; },
  persist: { hydrate: () => {}, saveUserSet: () => {}, readUserSet: () => null },
}));

let store: typeof import("./node-applied-store.server");
let delivery: typeof import("./node-delivery");

const set = {
  ssh: [
    { username: "alice", accountId: "a1" },
    { username: "bob", accountId: "b1" },
  ],
};

beforeEach(async () => {
  kv.clear();
  vi.resetModules();
  store = await import("./node-applied-store.server");
  delivery = await import("./node-delivery");
});

function report(nodeId: string) {
  const row = store.readNodeApplied(nodeId)!;
  return {
    nodeId,
    pushed: store.appliedAccountCount(row),
    counts: row.confirmed!.counts,
    users: row.confirmed!.users,
    accountIds: row.confirmed!.accountIds,
    confirmedAt: row.confirmed!.at,
    last: row.last ? { held: false, ...row.last } : null,
    mirrored: null,
  } as any;
}

describe("partial node confirmation", () => {
  it("confirms the accounts the node created and flags only the failed one", () => {
    store.confirmAppliedFromHeartbeat("n1", set, { ssh: ["bob"] });
    const r = report("n1");
    expect(r.users.ssh).toEqual(["alice"]);
    expect(delivery.accountDelivery(r, { id: "a1", username: "alice", protocol: "ssh" })).toBe("pushed");
    expect(delivery.accountDelivery(r, { id: "b1", username: "bob", protocol: "ssh" })).toBe("failed");
  });

  it("confirms every account once the node's retry succeeds", () => {
    store.confirmAppliedFromHeartbeat("n1", set, { ssh: ["bob"] });
    store.confirmAppliedFromHeartbeat("n1", set, {});
    const r = report("n1");
    expect(r.users.ssh.sort()).toEqual(["alice", "bob"]);
    expect(delivery.accountDelivery(r, { id: "b1", username: "bob", protocol: "ssh" })).toBe("pushed");
  });
});
