// A fresh node must get its pending accounts on its FIRST heartbeat.
//
// The pending set is written under the panel registry row id, while the beat
// arrives under whatever id the agent reports (label or stable uuid). When
// those names differ the beat used to find nothing pending, so the push stayed
// "queued for first heartbeat" until an operator pressed Force re-pin.

import { beforeEach, describe, expect, it, vi } from "vitest";

const kv = new Map<string, unknown>();
const disk = new Map<string, unknown>();

vi.mock("@/lib/panel-store.server", () => ({
  kvGet: (k: string) => kv.get(k) ?? null,
  kvPut: (k: string, v: unknown) => { kv.set(k, v); return true; },
  persist: {
    saveUserSet: (nodeId: string, e: unknown) => { disk.set(nodeId, e); },
    readUserSet: (nodeId: string) => disk.get(nodeId) ?? null,
    hydrate: () => {},
    savePin: () => {},
  },
}));

vi.mock("@/lib/heartbeat/state.server", () => ({
  userSets: new Map(),
  userSetSeq: { v: 0 },
  rev: { v: 0 },
}));

const users = { xray: [{ username: "ibrahim-xhttp", accountId: "acc-1" }], ssh: [], zivpn: [] };

describe("pending user set alias resolution", () => {
  beforeEach(() => {
    kv.clear();
    disk.clear();
    kv.set("panel:kv:nodes.v1", [{ id: "ae-du-01", uuid: "uuid-ae-du-01" }]);
  });

  it("returns a set written under the registry id to a beat keyed by uuid", async () => {
    const { writeNodeUserSet, readNodeUserSet } = await import(
      "@/lib/heartbeat/user-sets.server"
    );
    const { rev } = writeNodeUserSet("ae-du-01", users as never);
    const byUuid = readNodeUserSet("uuid-ae-du-01");
    expect(byUuid?.rev).toBe(rev);
    expect(byUuid?.users.xray).toHaveLength(1);
  });

  it("returns a set written under the uuid to a beat keyed by the label", async () => {
    const { writeNodeUserSet, readNodeUserSet } = await import(
      "@/lib/heartbeat/user-sets.server"
    );
    const { rev } = writeNodeUserSet("uuid-ae-du-01", users as never);
    expect(readNodeUserSet("ae-du-01")?.rev).toBe(rev);
  });

  it("still works for a node that is not in the registry yet", async () => {
    const { writeNodeUserSet, readNodeUserSet } = await import(
      "@/lib/heartbeat/user-sets.server"
    );
    const { rev } = writeNodeUserSet("brand-new", users as never);
    expect(readNodeUserSet("brand-new")?.rev).toBe(rev);
  });
});

describe("confirmed-applied alias resolution", () => {
  beforeEach(() => {
    kv.clear();
    kv.set("panel:kv:nodes.v1", [{ id: "ae-du-01", uuid: "uuid-ae-du-01" }]);
  });

  it("shows a heartbeat confirmation keyed by uuid on the registry-id card", async () => {
    const { confirmAppliedFromHeartbeat, readNodeApplied, appliedAccountCount } = await import(
      "@/lib/node-applied-store.server"
    );
    confirmAppliedFromHeartbeat("uuid-ae-du-01", users as never);
    const row = readNodeApplied("ae-du-01");
    expect(row?.confirmed?.users.xray).toEqual(["ibrahim-xhttp"]);
    expect(appliedAccountCount(row)).toBe(1);
  });
});
