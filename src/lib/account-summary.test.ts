import { describe, it, expect, vi } from "vitest";

// The summary only needs two things from the node registry: which nodes an
// account is assigned to, and each node's root VPN domain.
vi.mock("@/lib/connection-profiles", () => ({
  assignedNodesFor: (a: { protocol: string }) =>
    a.protocol === "ssh"
      ? [
          { id: "sg-sin-02", tag: "SIN02", country: "SG" },
          { id: "local-01", tag: "LOCAL01", country: "US" },
        ]
      : [],
  hostFor: (n: { id: string }) => (n.id === "sg-sin-02" ? "sg-sin02.edge-grvpn.com" : ""),
}));
vi.mock("@/lib/nodes-store", () => ({
  flagFor: (cc: string) => (cc === "SG" ? "🇸🇬" : "🇺🇸"),
  countryName: (cc: string) => (cc === "SG" ? "Singapore" : "United States"),
}));

import {
  buildAccountSummary,
  SSH_PLAIN_PORTS,
  SSH_TLS_PORTS,
} from "@/lib/account-summary";
import type { Account, ConnectionProfile } from "@/lib/api";

const sshAccount = {
  id: "a1",
  username: "ibrahim",
  protocol: "ssh",
  password: "ibrahim",
  status: "active",
  usedBytes: 0,
  online: 0,
  ipLimit: 50,
  expiresAt: new Date(Date.now() + 6 * 864e5).toISOString(),
} as unknown as Account;

/** Body lines ("│ ...") of one "▸ Name" box. */
function boxLines(text: string, name: string): string[] {
  const body = text.split(/^▸ /m).find((b) => b.startsWith(name));
  return body ? body.split("\n").filter((l) => l.startsWith("│")) : [];
}

describe("copied account summary", () => {
  it("lists every assigned SSH node under Servers and nothing else", () => {
    const text = buildAccountSummary(sshAccount, { loginUsername: "vortexa-ibrahim" }, 0, 0, []);

    expect(text).toContain("▸ Servers (2 nodes)");
    const servers = boxLines(text, "Servers");
    expect(servers).toContain("│ Node        : 🇸🇬 Singapore · SIN02");
    expect(servers).toContain("│ Host        : sg-sin02.edge-grvpn.com");
    expect(servers).toContain("│ Node        : 🇺🇸 United States · LOCAL01");
    expect(servers).toContain("│ Host        : no VPN domain set");
    // The host box must stay host-only.
    expect(servers.some((l) => /Protocol|TLS ports|Plain ports/.test(l))).toBe(false);
  });

  it("gives protocol and both port lists their own Access box, one line each", () => {
    const text = buildAccountSummary(sshAccount, {}, 0, 0, []);

    const access = boxLines(text, "Access");
    expect(access).toHaveLength(3);
    expect(access[0]).toBe("│ Protocol    : SSH / WS");
    expect(access[1]).toBe(`│ TLS ports   : ${SSH_TLS_PORTS.join(", ")}`);
    expect(access[2]).toBe(`│ Plain ports : ${SSH_PLAIN_PORTS.join(", ")}`);
    // Servers, then Access, then Limits — the customer reads them in that order.
    expect(text.indexOf("▸ Servers")).toBeLessThan(text.indexOf("▸ Access"));
    expect(text.indexOf("▸ Access")).toBeLessThan(text.indexOf("▸ Limits"));
  });

  it("keeps a single-host account's Server box host-only too", () => {
    const vless = {
      ...sshAccount,
      protocol: "vless",
      uuid: "11111111-1111-1111-1111-111111111111",
    } as unknown as Account;
    const profiles = [
      { host: "sg-sin02.edge-grvpn.com", port: 443, security: "tls" },
      { host: "sg-sin02.edge-grvpn.com", port: 8080, security: "none" },
    ] as unknown as ConnectionProfile[];

    const text = buildAccountSummary(vless, {}, 0, 0, profiles);

    expect(boxLines(text, "Server")).toEqual([
      "│ Host        : sg-sin02.edge-grvpn.com",
    ]);
    expect(boxLines(text, "Access")).toEqual([
      "│ Protocol    : VLESS",
      "│ TLS ports   : 443",
      "│ Plain ports : 8080",
    ]);
  });
});
