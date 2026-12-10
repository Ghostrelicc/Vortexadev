import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CF_PLAIN_PORTS,
  CF_TLS_PORTS,
  GRPC_SERVICES,
  isPrivateAddress,
  publicPortsFor,
} from "./transport-ports";

describe("transport public endpoints", () => {
  it("honours selected TCP TLS and plain Cloudflare ports", () => {
    expect(publicPortsFor("vless", "tcp", "tls", 2053)).toEqual([2053]);
    expect(publicPortsFor("trojan", "tcp", "ntls", 8080)).toEqual([]);
    expect(publicPortsFor("vless", "tcp", "tls", 80)).toEqual([443]);
    expect(publicPortsFor("trojan", "tcp", "ntls", 443)).toEqual([]);
  });

  it("keeps VMess TCP on dedicated ports and gRPC on TLS ports", () => {
    expect(publicPortsFor("vmess", "tcp", "tls", 443)).toEqual([2087]);
    expect(publicPortsFor("vmess", "tcp", "ntls", 80)).toEqual([]);
    expect(publicPortsFor("vless", "grpc", "tls", 8443)).toEqual([8443]);
  });

  it("rejects private, loopback, link-local and CGNAT addresses", () => {
    for (const host of ["10.0.0.1", "172.16.1.1", "192.168.1.2", "127.0.0.1", "169.254.2.3", "100.64.0.1", "::1", "fe80::1", "node.local"]) {
      expect(isPrivateAddress(host), host).toBe(true);
    }
    expect(isPrivateAddress("vpn.example.com")).toBe(false);
    expect(isPrivateAddress("203.0.113.10")).toBe(false);
  });

  it("keeps panel, node and nginx constants in sync", () => {
    const node = readFileSync(resolve(process.cwd(), "node/agent/services/xray_config.py"), "utf8");
    const render = readFileSync(resolve(process.cwd(), "node/render-config.sh"), "utf8");
    for (const [proto, service] of Object.entries(GRPC_SERVICES)) {
      expect(node).toContain(`"${proto}": "${service}"`);
      expect(render).toContain(`/${service}/`);
    }
    for (const port of CF_TLS_PORTS.filter((p) => p !== 2087)) {
      expect(node).toContain(String(port));
      expect(render).toContain(String(port));
    }
    for (const port of CF_PLAIN_PORTS.filter((p) => p !== 2086)) {
      expect(node).toContain(String(port));
      expect(render).toContain(String(port));
    }
  });
});