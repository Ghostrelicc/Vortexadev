import { describe, it, expect } from "vitest";
import { mergeNodeRow, type NodeRow } from "@/lib/nodes-store";

const base = {
  id: "sg-sin-02", uuid: "u-1", country: "SG", city: "sin", seq: 2, tag: "sg-sin-02", ip: "13.212.91.11",
  panelDomain: "", vpnDomain: "", agentPort: 9443, allowedPanelIps: [], bearerSecret: "", mTlsFingerprint: "",
  protocols: ["xray"], xrayTransports: [], xhttpMode: ["auto"], trafficLimitGiB: 0, trafficUsedBytes: 0,
  status: "enabled", lastSeenAt: 1, lastError: "", version: "2.33.0", isMaster: false, createdAt: 1,
} as unknown as NodeRow;

describe("node domain survives stale copies", () => {
  it("keeps a newer admin-set domain over an older browser copy", () => {
    const server = { ...base, vpnDomain: "sg-sin02-new.example.com", adminEditedAt: 2000 };
    const staleLocal = { ...base, vpnDomain: "old.example.com", adminEditedAt: 1000 };
    expect(mergeNodeRow(server, staleLocal).vpnDomain).toBe("sg-sin02-new.example.com");
  });

  it("keeps the local domain when the local edit is the newer one", () => {
    const server = { ...base, vpnDomain: "old.example.com", adminEditedAt: 1000 };
    const local = { ...base, vpnDomain: "sg-sin02-new.example.com", adminEditedAt: 2000 };
    expect(mergeNodeRow(server, local).vpnDomain).toBe("sg-sin02-new.example.com");
  });

  it("never blanks a stored domain from a copy that has none", () => {
    const server = { ...base, vpnDomain: "sg-sin02-new.example.com" };
    const local = { ...base, vpnDomain: "" };
    expect(mergeNodeRow(server, local).vpnDomain).toBe("sg-sin02-new.example.com");
  });
});
