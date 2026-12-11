import { describe, expect, it } from "vitest";
import { realityLink, setRealityParams, setFleetReality, realityForNode } from "./reality-link";

const hop = {
  publicKey: "OuIYnViuKQCHZ7w3PvE5GqjPEHj755ltmSpZ0NRH2EI",
  shortId: "a1b2c3d4e5f60718",
  serverName: "vpn.test",
  fingerprint: "chrome",
};
const U = "11111111-1111-4111-8111-111111111111";

describe("realityLink (matches backend _reality_uri)", () => {
  it("REALITY TCP", () => {
    expect(realityLink({ uuid: U, host: "vpn.test", net: "reality-tcp", hop, remark: "alice" })).toBe(
      `vless://${U}@vpn.test:443?encryption=none&type=tcp&security=reality&sni=vpn.test&fp=chrome&pbk=${hop.publicKey}&sid=${hop.shortId}&spx=%2Fspider&flow=xtls-rprx-vision&headerType=none#alice`,
    );
  });
  it("REALITY xHTTP is stream-one, no flow", () => {
    const l = realityLink({ uuid: U, host: "vpn.test", net: "reality-xhttp", hop, flow: "xtls-rprx-vision", remark: "a" });
    expect(l).toContain("type=xhttp&security=reality");
    expect(l).toContain("&path=%2Fplayback&mode=stream-one&host=vpn.test");
    expect(l).not.toContain("flow=");
  });
  it("no params for nodes that never reported keys", () => {
    setFleetReality(null);
    setRealityParams({ a: { tcp: hop }, b: { tcp: { publicKey: "x" } } });
    expect(realityForNode(["a"])?.tcp?.publicKey).toBe(hop.publicKey);
    expect(realityForNode(["b"])).toBeUndefined();
  });
  it("never uses a fleet key for a node without its own public report", () => {
    setRealityParams({});
    setFleetReality({ ...hop, serverName: "" });
    const params = realityForNode(["new-node"], "vpn.test");
    expect(params).toBeUndefined();
    setFleetReality(null);
  });
  it("keeps the supported TCP UDP443 Vision flow", () => {
    const link = realityLink({ uuid: U, host: "vpn.test", net: "reality-tcp", hop, flow: "xtls-rprx-vision-udp443", remark: "a" });
    expect(link).toContain("flow=xtls-rprx-vision-udp443");
  });
});
