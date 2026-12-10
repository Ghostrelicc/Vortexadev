import { describe, expect, it } from "vitest";
import { adoptLegacyValue } from "./legacy-kv-adopt.server";

describe("adoptLegacyValue", () => {
  it("keeps the server's live check-in facts for the local node", () => {
    const server = [{ id: "local-01", lastSeenAt: 2_000, version: "2.44.1", vpnDomain: "" }];
    const legacy = [{ id: "local-01", lastSeenAt: 1_000, version: "local-node", vpnDomain: "vpn.example.com" }];
    const [row] = adoptLegacyValue("nodes.v1", server, legacy) as Array<Record<string, unknown>>;
    expect(row.lastSeenAt).toBe(2_000);
    expect(row.version).toBe("2.44.1");
    expect(row.vpnDomain).toBe("vpn.example.com");
  });

  it("adds a node only the old store knew, unless it was deleted", () => {
    const server = [{ id: "local-01" }];
    const legacy = [{ id: "local-01" }, { id: "sg-sin-01" }, { id: "gone-01" }];
    const out = adoptLegacyValue("nodes.v1", server, legacy, { isDeleted: (id) => id === "gone-01" }) as Array<{ id: string }>;
    expect(out.map((r) => r.id)).toEqual(["local-01", "sg-sin-01"]);
  });

  it("never carries a tombstone for the panel's own node", () => {
    const out = adoptLegacyValue("nodes.deleted.v1", {}, { "local-01": 5, "old-01": 6 }) as Record<string, number>;
    expect(out).toEqual({ "old-01": 6 });
  });

  it("adds account assignments the server store is missing", () => {
    const server = { acc1: { nodeIds: ["local-01"] } };
    const legacy = { acc1: { nodeIds: ["sg-sin-01"] }, acc2: { nodeIds: ["local-01"] } };
    expect(adoptLegacyValue("accountScopes.v1", server, legacy)).toEqual({
      acc1: { nodeIds: ["local-01"] },
      acc2: { nodeIds: ["local-01"] },
    });
  });

  it("takes a newer saved config from the old store", () => {
    const server = { "local-01": [{ id: "c1", port: 1, updatedAt: 1 }] };
    const legacy = { "local-01": [{ id: "c1", port: 2, updatedAt: 9 }, { id: "c2", port: 3 }] };
    expect(adoptLegacyValue("nodeConfigs.v1", server, legacy)).toEqual({
      "local-01": [{ id: "c1", port: 2, updatedAt: 9 }, { id: "c2", port: 3 }],
    });
  });
});
