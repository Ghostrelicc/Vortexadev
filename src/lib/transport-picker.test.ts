import { describe, expect, it } from "vitest";
import * as P from "./transport-picker";

const E: P.PickerState = { transports: [], modes: [] };
const V = "vless";

describe("transport picker", () => {
  it("TCP TLS only", () => {
    const s = P.toggleTcpCard(E, V);
    expect(s.transports).toEqual(["tcp"]);
  });
  it("TCP REALITY only", () => {
    let s = P.toggleTcpCard(E, V);
    s = P.toggleTcpSecurity(s, "reality", V);
    s = P.toggleTcpSecurity(s, "tls", V);
    expect(s.transports).toEqual(["reality-tcp"]);
    expect(P.tcpOn(s)).toBe(true);
  });
  it("TCP both, then last off turns TCP off", () => {
    let s = P.toggleTcpSecurity(P.toggleTcpCard(E, V), "reality", V);
    expect(s.transports.sort()).toEqual(["reality-tcp", "tcp"]);
    s = P.toggleTcpSecurity(P.toggleTcpSecurity(s, "tls", V), "reality", V);
    expect(P.tcpOn(s)).toBe(false);
  });
  it("xHTTP auto + stream-one is not exclusive", () => {
    let s = P.toggleXhttpCard(E, V);
    s = P.toggleMode(s, "stream-one", V);
    expect(P.serializeModes(s.modes)).toBe("auto,stream-one");
    expect(s.transports).toContain("xhttp");
  });
  it("stream-one REALITY only leaves no stray xhttp", () => {
    let s = P.toggleStreamOneCard(E, V);
    s = P.toggleStreamOneSecurity(s, "reality", V);
    s = P.toggleStreamOneSecurity(s, "tls", V);
    expect(s.transports).toEqual(["reality-xhttp"]);
    expect(s.modes).toEqual([]);
  });
  it("stream-one TLS + REALITY", () => {
    let s = P.toggleStreamOneCard(E, V);
    s = P.toggleStreamOneSecurity(s, "reality", V);
    expect(s.transports.sort()).toEqual(["reality-xhttp", "xhttp"]);
    expect(s.modes).toEqual(["stream-one"]);
  });
  it("flow hidden without TCP and sent empty", () => {
    const s = P.toggleXhttpCard({ transports: ["ws"], modes: [] }, V);
    expect(P.showFlow(s, V)).toBe(false);
    expect(P.flowToSend(s, V, "xtls-rprx-vision")).toBe("");
    expect(P.flowToSend(P.toggleTcpCard(s, V), V, "xtls-rprx-vision")).toBe("xtls-rprx-vision");
  });
  it("modes survive create → edit round trip", () => {
    const saved = P.serializeModes(["auto", "stream-one"]);
    expect(P.parseModes(saved)).toEqual(["auto", "stream-one"]);
  });
  it("REALITY never survives for VMess/Trojan", () => {
    const s = P.normalize({ transports: ["tcp", "reality-tcp", "reality-xhttp"], modes: [] }, "vmess");
    expect(s.transports).toEqual(["tcp"]);
  });
});
