import { beforeEach, describe, expect, it } from "vitest";
import { normalizeClientIp } from "@/lib/fleet-sync.server";
import { computeFleetSync, type FleetSyncSnapshot } from "./fleet-sync.server";

const g = globalThis as unknown as { __fleetSync?: FleetSyncSnapshot };

beforeEach(() => {
  g.__fleetSync = { syncedAt: 0, presence: {}, nodeStatus: {}, onlineUsers: [] };
});

function tick(beats: Parameters<typeof computeFleetSync>[0]["beats"], now: number) {
  const snap = computeFleetSync({ beats, fleetIps: {} }, now);
  g.__fleetSync = snap;
  return snap;
}

describe("fleet presence snapshot", () => {
  it("keeps an account online through 15 s of beats that do not list it", () => {
    tick({ n1: { lastSeenAt: 1_000, onlineUsers: ["acc-1"] } }, 1_000);
    const snap = tick({ n1: { lastSeenAt: 16_000, onlineUsers: [] } }, 16_000);
    expect(Object.values(snap.presence).find((r) => r.accountId === "acc-1")?.onlineNodeId).toBe("n1");
  });

  it("marks the account offline once it has been silent past the grace window", () => {
    tick({ n1: { lastSeenAt: 1_000, onlineUsers: ["acc-1"] } }, 1_000);
    const snap = tick({ n1: { lastSeenAt: 22_000, onlineUsers: [] } }, 22_000);
    expect(Object.values(snap.presence).find((r) => r.accountId === "acc-1")?.onlineNodeId).toBeNull();
  });

  it("counts Xray users from onlineUsers even when the beat has other session rows", () => {
    const snap = tick({
      n1: {
        lastSeenAt: 1_000,
        sessions: [{ accountId: "ssh-1", user: "bob", protocol: "ssh", ip: "1.1.1.1" }],
        onlineUsers: ["ssh-1", "xray-1"],
      },
    }, 1_000);
    expect(snap.onlineUsers).toContain("xray-1");
  });

  it("keeps every client IP of an account with 100 connected devices", () => {
    const sessions = Array.from({ length: 100 }, (_, i) => ({
      accountId: "acc-1", user: "alice", protocol: "vless", ip: `10.0.0.${i + 1}`,
    }));
    const snap = tick({ n1: { lastSeenAt: 1_000, sessions } }, 1_000);
    const row = Object.values(snap.presence).find((r) => r.accountId === "acc-1");
    expect(row?.ips).toHaveLength(100);
    expect(row?.ip).toBe("10.0.0.1");
  });
});

describe("client IP behind Cloudflare", () => {
  it("keeps only the customer address from a forwarded chain", () => {
    expect(normalizeClientIp("203.0.113.7, 172.70.1.2")).toBe("203.0.113.7");
  });
  it("unwraps IPv4-mapped addresses", () => {
    expect(normalizeClientIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });
});
