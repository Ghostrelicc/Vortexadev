import { describe, expect, it } from "vitest";
import { kvGet, kvMergeEntries, kvPut } from "@/lib/panel-store.server";

const KEY = "panel:kv:accountScopes.v1";

describe("account assignment queue", () => {
  it("keeps both admins' assignments when they save at the same time", async () => {
    kvPut(KEY, { old: { restricted: true, nodes: ["node-1"] } });
    await Promise.all([
      kvMergeEntries(KEY, { acc1: { restricted: true, nodes: ["node-1"] } }),
      kvMergeEntries(KEY, { acc2: { restricted: true, nodes: ["node-1"] } }),
    ]);
    const v = kvGet(KEY) as Record<string, unknown>;
    expect(Object.keys(v).sort()).toEqual(["acc1", "acc2", "old"]);
  });

  it("removes only the account that was explicitly removed", async () => {
    kvPut(KEY, { a: { nodes: ["n"] }, b: { nodes: ["n"] } });
    await kvMergeEntries(KEY, {}, ["a"]);
    expect(Object.keys(kvGet(KEY) as object)).toEqual(["b"]);
  });
});
