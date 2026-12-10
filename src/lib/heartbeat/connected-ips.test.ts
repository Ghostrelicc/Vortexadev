import { beforeEach, describe, expect, it } from "vitest";
import { fleetIps } from "./state.server";
import { flushFleetIpWrites, mergeSessions, planeIps, readFleetIps, recordUserIps } from "./ip-enforcement.server";
import { recordHeartbeatIps } from "./beat-finalize.server";
import { CONNECTION_TTL_MS } from "../connection-freshness";
import { vi } from "vitest";

const ACCOUNT = "b76b9c4f-be3b-4049-a3c5-1badc1f5fda9";

describe("connected IP heartbeat registry", () => {
  beforeEach(() => { fleetIps.clear(); planeIps.clear(); });
  it("backfills UUID-keyed IPs without duplicating display-name sessions", () => {
    const sessions = mergeSessions([{ accountId: ACCOUNT, user: "alice", protocol: "vless", service: "xray" }],
      [ACCOUNT], { [ACCOUNT]: ["203.0.113.10", "203.0.113.11"] }, []);
    expect(sessions).toHaveLength(2);
    expect(sessions.map((row) => row.ip)).toEqual(["203.0.113.10", "203.0.113.11"]);
    expect(sessions.every((row) => row.accountId === ACCOUNT && row.user === "alice" && row.protocol === "vless")).toBe(true);
  });
  it("does not carry a previous session forward for a user no longer reported online", () => {
    const prev = [{ accountId: ACCOUNT, user: "alice", ip: "203.0.113.10", protocol: "vless", transport: "ws", service: "xray", since: 1 }];
    expect(mergeSessions(undefined, [], undefined, prev)).toEqual([]);
    expect(mergeSessions(undefined, [ACCOUNT], undefined, prev)).toHaveLength(1);
  });
  it("retains all device addresses and measured upload/download in the feed", () => {
    recordUserIps("node-1", { [ACCOUNT]: ["203.0.113.10", "203.0.113.11"] }, undefined, "xray",
      { [ACCOUNT]: { "203.0.113.10": { up: 0, down: 1024 }, "203.0.113.11": { up: 512, down: 2048 } } });
    const devices = readFleetIps()[ACCOUNT]?.devices;
    expect(devices).toHaveLength(2);
    expect(devices?.find((row) => row.ip === "203.0.113.10")).toMatchObject({ up: 0, down: 1024 });
    expect(devices?.find((row) => row.ip === "203.0.113.11")).toMatchObject({ up: 512, down: 2048 });
    recordUserIps("node-1", {}, undefined, "ssh");
    expect(readFleetIps()[ACCOUNT]?.devices).toHaveLength(2);
    recordUserIps("node-1", {}, undefined, "xray");
    expect(readFleetIps()[ACCOUNT]).toBeUndefined();
    flushFleetIpWrites();
  });
  it("classifies SSH devices in mixed heartbeats without losing either plane", () => {
    recordHeartbeatIps({ nodeId: "mixed-node", userIps: {
      [ACCOUNT]: ["203.0.113.10"], "ssh-account": ["203.0.113.11"],
    }, sessions: [{ accountId: "ssh-account", user: "alice", protocol: "ssh" }] });
    const view = readFleetIps();
    expect(view[ACCOUNT]?.devices[0]?.svc).toEqual(["xray"]);
    expect(view["ssh-account"]?.devices[0]?.svc).toEqual(["ssh"]);
    recordUserIps("mixed-node", {}, undefined, "xray");
    expect(readFleetIps()["ssh-account"]?.ips).toEqual(["203.0.113.11"]);
    flushFleetIpWrites();
  });
  it("keeps every IP for the same silent-node window as presence", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      recordUserIps("node-ttl", { [ACCOUNT]: ["203.0.113.10", "203.0.113.11"] });
      clock.mockReturnValue(116_000);
      expect(readFleetIps()[ACCOUNT]?.ips).toHaveLength(2);
      clock.mockReturnValue(100_000 + CONNECTION_TTL_MS + 1);
      expect(readFleetIps()[ACCOUNT]).toBeUndefined();
    } finally { clock.mockRestore(); flushFleetIpWrites(); }
  });
});