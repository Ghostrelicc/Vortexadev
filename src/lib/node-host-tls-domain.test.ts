import { describe, expect, it } from "vitest";
import { upsertNodeHost, tlsSafeDomain, nodeHostSeeds } from "./node-host-entries-store";

describe("non-TLS domains only apply to NTLS configs", () => {
  it("TLS configs keep the default VPN domain when a non-TLS domain is chosen", () => {
    upsertNodeHost("n-tls-1", { address: "plain.example.com", tls: false });
    expect(tlsSafeDomain("n-tls-1", "plain.example.com", "vpn.example.com")).toBe("vpn.example.com");
  });

  it("a domain with its own certificate is used for TLS configs", () => {
    upsertNodeHost("n-tls-2", { address: "secure.example.com", tls: true, validation: { state: "valid" } });
    expect(tlsSafeDomain("n-tls-2", "secure.example.com", "vpn.example.com")).toBe("secure.example.com");
  });

  it("non-TLS domains are never offered as TLS addresses", () => {
    upsertNodeHost("n-tls-3", { address: "plain3.example.com", tls: false });
    expect(nodeHostSeeds("n-tls-3", "vmess", "ws", "tls").map((s) => s.addr)).not.toContain("plain3.example.com");
    expect(nodeHostSeeds("n-tls-3", "vmess", "ws", "ntls").map((s) => s.addr)).toContain("plain3.example.com");
  });
});
