import { describe, expect, it } from "vitest";
import { buildConfigLink, effectiveSni, generatedConfigPath, matchesConfigTransport, validateConfig, type NodeConfig } from "@/lib/node-configs";

const base: NodeConfig = {
  id: "a1",
  nodeId: "n1",
  name: "VLESS WS TLS Cloudflare",
  protocol: "vless",
  transport: "ws",
  security: "tls",
  address: "104.16.1.1",
  host: "cf.example.com",
  sni: "",
  port: 31001,
  path: "/cf",
  allowInsecure: false,
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
};

describe("node configs", () => {
  it("generates opaque transport paths and pathless TCP", () => {
    expect(generatedConfigPath("tcp")).toBe("");
    expect(generatedConfigPath("grpc")).toMatch(/^c[0-9a-f]{18}$/);
    const ws = generatedConfigPath("ws");
    expect(ws).toMatch(/^\/c[0-9a-f]{18}$/);
    expect(generatedConfigPath("ws")).not.toBe(ws);
  });

  it("matches custom profiles to the chosen account transport and REALITY mode", () => {
    expect(matchesConfigTransport(base, ["vless-tcp"])).toBe(false);
    expect(matchesConfigTransport(base, ["vless-ws"])).toBe(true);
    expect(matchesConfigTransport(base, " VLESS-WS,vless-tcp")).toBe(true);
    const reality = { ...base, transport: "tcp" as const, security: "reality" as const };
    expect(matchesConfigTransport(reality, ["tcp"])).toBe(false);
    expect(matchesConfigTransport(reality, ["reality-tcp"])).toBe(true);
  });
  it("keeps a custom REALITY SNI only when accepted by the server", () => {
    const config = { ...base, transport: "tcp" as const, security: "reality" as const, path: "", realityDest: "www.cloudflare.com:443", realityServerNames: ["www.cloudflare.com"], realityShortIds: ["0011223344556677"], sni: "www.cloudflare.com" };
    expect(validateConfig(config, [])).toEqual({});
    expect(validateConfig({ ...config, sni: "wrong.example.com" }, []).sni).toBe("Client SNI must match one of the REALITY server names");
    const link = new URL(buildConfigLink(config, { protocol: "vless", username: "alice", uuid: "u1" }, "vpn.example.com", "REALITY", "public-key"));
    expect(link.searchParams.get("sni")).toBe("www.cloudflare.com");
    expect(link.searchParams.get("spx")).toBe("/spider");
    expect(link.searchParams.has("path")).toBe(false);
    const generated = { ...config, realitySpiderX: "/0123456789abcdef" };
    const randomized = new URL(buildConfigLink(generated, { protocol: "vless", username: "alice", uuid: "u1" }, "vpn.example.com", "REALITY", "public-key"));
    expect(randomized.searchParams.get("spx")).toBe(generated.realitySpiderX);
  });
  it("rejects a duplicate name on the same node, case-insensitively", () => {
    expect(validateConfig({ ...base, id: "b2", name: "vless ws tls cloudflare", port: 31002 }, [base]).name).toBeTruthy();
  });

  it("rejects a port already used by another config on the node", () => {
    expect(validateConfig({ ...base, id: "b2", name: "Direct" }, [base]).port).toContain("Cloudflare");
  });

  it("allows two configs of the same type with distinct names and ports", () => {
    expect(validateConfig({ ...base, id: "b2", name: "Direct", port: 31002 }, [base])).toEqual({});
  });

  it("falls back SNI to host, then root domain", () => {
    expect(effectiveSni({ sni: "x.example.com", host: "cf.example.com" }, "vpn.example.com")).toBe("x.example.com");
    expect(effectiveSni({ sni: "", host: "cf.example.com" }, "vpn.example.com")).toBe("cf.example.com");
    expect(effectiveSni({ sni: "", host: "" }, "vpn.example.com")).toBe("vpn.example.com");
  });

  it("builds a link with the config's own address, port, sni and name", () => {
    const link = buildConfigLink(base, { protocol: "vless", uuid: "u-1", username: "alice" }, "vpn.example.com", base.name);
    const u = new URL(link);
    expect(u.hostname).toBe("104.16.1.1");
    expect(u.port).toBe("31001");
    expect(u.searchParams.get("sni")).toBe("cf.example.com");
    expect(decodeURIComponent(u.hash.slice(1))).toBe("VLESS WS TLS Cloudflare");
  });
});
