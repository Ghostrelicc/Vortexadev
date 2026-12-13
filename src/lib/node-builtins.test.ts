import { describe, expect, it } from "vitest";
import { builtinSpiderPaths, nodeBuiltins } from "./node-builtins";

describe("existing node default configs", () => {
  it("shows VLESS TLS and non-TLS for the canonical xray node protocol", () => {
    expect(nodeBuiltins({ protocols: ["xray"], xrayTransports: ["vless-ws"] }).filter((c) => c.sec !== "reality")).toEqual([
      { proto: "vless", net: "ws", sec: "tls", port: 443 },
      { proto: "vless", net: "ws", sec: "ntls", port: 80 },
    ]);
  });
  it("shows the node's REALITY config", () => {
    expect(nodeBuiltins({ protocols: ["xray"], xrayTransports: ["vless-reality-tcp"] })).toEqual([
      { proto: "vless", net: "tcp", sec: "reality", port: 443 },
      { proto: "vless", net: "xhttp", sec: "reality", port: 443 },
    ]);
  });
  it("shows the dedicated TCP ports reported by the node", () => {
    const configs = nodeBuiltins(
      { protocols: ["xray"], xrayTransports: ["vless-tcp", "vmess-tcp", "trojan-tcp"] },
      {
        tcpTlsPorts: [2447],
        vmessTcpTlsPort: 2444,
        tcp: { publicKey: "public-key", shortId: "1234567890abcdef", serverName: "example.com", port: 2449 },
      },
    );
    expect(configs.filter((c) => c.net === "tcp")).toEqual([
      { proto: "vless", net: "tcp", sec: "tls", port: 2447 },
      { proto: "vmess", net: "tcp", sec: "tls", port: 2444 },
      { proto: "trojan", net: "tcp", sec: "tls", port: 2447 },
      { proto: "vless", net: "tcp", sec: "reality", port: 2449 },
    ]);
    expect(configs.some((c) => c.sec === "reality" && c.net === "xhttp")).toBe(false);
  });
  it("lists REALITY on an Xray node whose saved list never named it", () => {
    const reality = nodeBuiltins({ protocols: ["xray"], xrayTransports: ["vless-ws", "vmess-ws"] }).filter((c) => c.sec === "reality");
    expect(reality).toEqual([
      { proto: "vless", net: "tcp", sec: "reality", port: 443 },
      { proto: "vless", net: "xhttp", sec: "reality", port: 443 },
    ]);
  });
  it("does not invent Xray defaults for an SSH-only node", () => {
    expect(nodeBuiltins({ protocols: ["ssh"], xrayTransports: [] })).toEqual([]);
  });
  it("keeps the default TLS spider paths tied to the existing listeners", () => {
    expect(builtinSpiderPaths("vless", "ws")).toEqual([{ path: "/stream" }]);
    expect(builtinSpiderPaths("vless", "xhttp")).toEqual([
      { mode: "stream-up", path: "/download" },
      { mode: "stream-one", path: "/playback" },
      { mode: "packet-up", path: "/metrics" },
      { mode: "auto", path: "/gateway" },
    ]);
    expect(builtinSpiderPaths("vless", "tcp")).toEqual([]);
  });
});