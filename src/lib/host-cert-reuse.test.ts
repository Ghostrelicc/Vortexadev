import { describe, expect, it } from "vitest";
import { canReuseNodeCert } from "./host-tls-verdict";
import { rewrite } from "./api-prefix";

const NOW = Date.parse("2026-11-09T00:00:00Z");
const cert = (names: string[], validTo = "Jan 29 13:53:32 2027 GMT") => ({ reached: true, authorized: true, names, validTo });

describe("reuse the node's existing certificate when adding a domain", () => {
  it("reuses a valid cert that already covers the exact domain", () => {
    expect(canReuseNodeCert(cert(["sg-sin01.edge-grvpn.com"]), "sg-sin01.edge-grvpn.com", { now: NOW })).toBe(true);
  });

  it("reuses an existing wildcard that covers the domain", () => {
    expect(canReuseNodeCert(cert(["*.edge-grvpn.com"]), "sg-sin01.edge-grvpn.com", { now: NOW })).toBe(true);
  });

  it("issues a new cert when the node's cert is for another name", () => {
    expect(canReuseNodeCert(cert(["other.example.com"]), "sg-sin01.edge-grvpn.com", { now: NOW })).toBe(false);
  });

  it("issues a new cert when the existing one is untrusted or unreachable", () => {
    expect(canReuseNodeCert({ ...cert(["sg-sin01.edge-grvpn.com"]), authorized: false }, "sg-sin01.edge-grvpn.com", { now: NOW })).toBe(false);
    expect(canReuseNodeCert({ reached: false, authorized: false, names: [] }, "sg-sin01.edge-grvpn.com", { now: NOW })).toBe(false);
  });

  it("issues a new cert when fewer than 10 days remain", () => {
    expect(canReuseNodeCert(cert(["sg-sin01.edge-grvpn.com"], "Nov 15 00:00:00 2026 GMT"), "sg-sin01.edge-grvpn.com", { now: NOW })).toBe(false);
  });

  it("issues a wildcard when one is requested but only an exact-name cert exists", () => {
    expect(canReuseNodeCert(cert(["sg-sin01.edge-grvpn.com"]), "sg-sin01.edge-grvpn.com", { wildcardRoot: "edge-grvpn.com", now: NOW })).toBe(false);
  });
});

describe("panel under /dash", () => {
  it("sends built-in checks through /dash so they reach the panel, not the SSH bridge", () => {
    expect(rewrite("/_serverFn/abc", "/dash")).toBe("/dash/_serverFn/abc");
    expect(rewrite("/api/panel/kv", "/dash")).toBe("/dash/api/panel/kv");
    expect(rewrite("/dash/api/x", "/dash")).toBe("/dash/api/x");
    expect(rewrite("/_serverFn/abc", "")).toBe("/_serverFn/abc");
  });
});
