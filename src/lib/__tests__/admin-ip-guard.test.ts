import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIN_IP_TTL_MS,
  adminRequestIp,
  banSafeIps,
  clearAdminIpsForTest,
  noteAdminIp,
} from "@/lib/admin-ip-guard";

describe("admin never-ban addresses", () => {
  beforeEach(() => clearAdminIpsForTest());

  it("ships the admin's own address to the nodes with the settings allowlist", () => {
    noteAdminIp("198.51.100.9", 1_000);
    expect(banSafeIps(["10.0.0.5"], 2_000).sort()).toEqual(["10.0.0.5", "198.51.100.9"]);
  });

  it("forgets an admin address after 24 hours", () => {
    noteAdminIp("198.51.100.9", 0);
    expect(banSafeIps([], ADMIN_IP_TTL_MS + 1)).toEqual([]);
  });

  it("never records loopback (every request behind nginx)", () => {
    noteAdminIp("127.0.0.1", 0);
    noteAdminIp("::1", 0);
    expect(banSafeIps([], 1)).toEqual([]);
  });

  it("reads the nginx-verified address, not a client-supplied first hop", () => {
    const r = new Request("http://x/", { headers: { "x-forwarded-for": "6.6.6.6, 198.51.100.9" } });
    expect(adminRequestIp(r)).toBe("198.51.100.9");
    const real = new Request("http://x/", { headers: { "x-real-ip": "203.0.113.4", "x-forwarded-for": "6.6.6.6" } });
    expect(adminRequestIp(real)).toBe("203.0.113.4");
  });
});
