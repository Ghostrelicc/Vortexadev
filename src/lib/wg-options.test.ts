import { describe, expect, it } from "vitest";
import { compactWgOptions, wgOptionsError, wgSettingsError } from "@/lib/wg-options";

describe("WireGuard per-account options", () => {
  it("accepts MTU 1280 and 1500 but not 1279 or 1501", () => {
    expect(wgOptionsError({ clientMtu: 1280 })).toBe("");
    expect(wgOptionsError({ clientMtu: 1500 })).toBe("");
    expect(wgOptionsError({ clientMtu: 1279 })).not.toBe("");
    expect(wgOptionsError({ clientMtu: 1501 })).not.toBe("");
  });

  it("requires Jmin below Jmax for AmneziaWG", () => {
    expect(wgOptionsError({ jmin: 40, jmax: 70 })).toBe("");
    expect(wgOptionsError({ jmin: 70, jmax: 70 })).toBe("Jmin must be smaller than Jmax");
  });

  it("rejects a DNS value that is not an IP address", () => {
    expect(wgOptionsError({ dns1: "8.8.8.8" })).toBe("");
    expect(wgOptionsError({ dns1: "dns.google" })).toBe("DNS 1 must be an IP address");
  });

  it("blank fields are dropped so the panel default applies", () => {
    expect(compactWgOptions({ clientMtu: 1380, dns1: " ", allowedIps: "" })).toEqual({ clientMtu: 1380 });
  });
});

describe("WireGuard panel settings", () => {
  it("WireGuard and AmneziaWG cannot share a port", () => {
    expect(wgSettingsError({ wgPort: 51820, awgPort: 51821 })).toBe("");
    expect(wgSettingsError({ wgPort: 51820, awgPort: 51820 })).toBe("WireGuard and AmneziaWG need different ports");
  });

  it("refuses the DNS and ZIVPN UDP ports", () => {
    expect(wgSettingsError({ wgPort: 53, awgPort: 51821 })).toBe("UDP port 53 is used by another service");
    expect(wgSettingsError({ wgPort: 51820, awgPort: 5667 })).toBe("UDP port 5667 is used by another service");
  });

  it("obfuscation values are all-or-nothing", () => {
    expect(wgSettingsError({ wgPort: 1, awgPort: 2, awgS1: 20 })).toBe(
      "Fill in all of S1, S2, H1-H4 or leave them all empty",
    );
    expect(
      wgSettingsError({ wgPort: 1, awgPort: 2, awgS1: 20, awgS2: 30, awgH1: 11, awgH2: 22, awgH3: 33, awgH4: 44 }),
    ).toBe("");
  });
});
