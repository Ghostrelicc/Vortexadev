import { describe, expect, it } from "vitest";
import { certCoversHost, dnsMatchesNode, hostTlsVerdict, sanNames } from "./host-tls-verdict";

const good = { reached: true, authorized: true, names: ["sg-sin01.edge-grvpn.com"], issuer: "Let's Encrypt", validTo: "Jan 29 13:53:32 2027 GMT" };

describe("domain TLS check", () => {
  it("accepts a domain that points at the node and serves its own trusted certificate", () => {
    const v = hostTlsVerdict({ host: "sg-sin01.edge-grvpn.com", resolvedIps: ["13.212.91.11"], nodeIps: ["13.212.91.11"], proxied: false, cert: good });
    expect(v.ok).toBe(true);
    expect(v.servedByNode).toBe(true);
  });

  it("does not need an HTTP page on port 443, only the TLS handshake", () => {
    const v = hostTlsVerdict({ host: "sg-sin01.edge-grvpn.com", resolvedIps: ["13.212.91.11"], nodeIps: ["13.212.91.11"], proxied: false, cert: { ...good } });
    expect(v.detail).not.toMatch(/HTTP/);
  });

  it("rejects a domain whose IP is not the node", () => {
    const dns = dnsMatchesNode(["1.2.3.4"], ["13.212.91.11"], false);
    expect(dns.ok).toBe(false);
    expect(dns.detail).toContain("not this node (13.212.91.11)");
  });

  it("rejects a domain that does not resolve", () => {
    expect(dnsMatchesNode([], ["13.212.91.11"], false).ok).toBe(false);
  });

  it("allows a CDN-proxied domain without an IP match", () => {
    expect(dnsMatchesNode(["104.16.1.1"], ["13.212.91.11"], true).ok).toBe(true);
  });

  it("fails when the node serves a certificate for a different name", () => {
    const v = hostTlsVerdict({ host: "new.example.com", resolvedIps: ["13.212.91.11"], nodeIps: ["13.212.91.11"], proxied: false, cert: good });
    expect(v.ok).toBe(false);
    expect(v.detail).toContain("not new.example.com");
  });

  it("fails when the certificate is not trusted", () => {
    const v = hostTlsVerdict({ host: "sg-sin01.edge-grvpn.com", resolvedIps: ["13.212.91.11"], nodeIps: ["13.212.91.11"], proxied: false, cert: { ...good, authorized: false, error: "CERT_HAS_EXPIRED" } });
    expect(v.ok).toBe(false);
  });

  it("matches wildcard certificates for exactly one label", () => {
    expect(certCoversHost(["*.edge-grvpn.com"], "sg-sin01.edge-grvpn.com")).toBe(true);
    expect(certCoversHost(["*.edge-grvpn.com"], "a.b.edge-grvpn.com")).toBe(false);
  });

  it("reads certificate names from the subject alternative names", () => {
    expect(sanNames("DNS:a.example.com, DNS:b.example.com")).toEqual(["a.example.com", "b.example.com"]);
  });
});
