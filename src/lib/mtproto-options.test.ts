import { describe, expect, it } from "vitest";
import { MTP_DEFAULTS, mtpPortError, mtpSettingsError, newMtpSecret } from "@/lib/mtproto-options";

describe("Telegram proxy settings rules", () => {
  it("accepts the defaults", () => {
    expect(mtpSettingsError(MTP_DEFAULTS)).toBe("");
  });

  it("refuses ports the server already uses", () => {
    expect(mtpPortError(443)).toMatch(/already used/);
    expect(mtpPortError(22)).toMatch(/already used/);
    expect(mtpPortError(9443)).toBe("");
  });

  it("refuses an ad tag that is not 32 hex characters", () => {
    expect(mtpSettingsError({ ...MTP_DEFAULTS, adTag: "abc" })).toMatch(/Ad tag/);
    expect(mtpSettingsError({ ...MTP_DEFAULTS, adTag: "3c09c680b76ee91a4c25ad51f742267d" })).toBe("");
  });

  it("needs at least one link type", () => {
    expect(mtpSettingsError({ ...MTP_DEFAULTS, tls: false, secure: false })).toMatch(/at least one/);
  });

  it("checks per-server port overrides", () => {
    expect(mtpSettingsError({ ...MTP_DEFAULTS, nodes: { "node-1": { port: 80 } } })).toMatch(/node-1/);
    expect(mtpSettingsError({ ...MTP_DEFAULTS, nodes: { "node-1": { port: 2443 } } })).toBe("");
  });

  it("makes 32-hex secrets", () => {
    expect(newMtpSecret()).toMatch(/^[0-9a-f]{32}$/);
  });
});
