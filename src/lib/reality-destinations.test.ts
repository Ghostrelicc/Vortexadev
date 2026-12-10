import { describe, expect, it, vi } from "vitest";
import { DEFAULT_REALITY_DESTS, parseRealityDests } from "./reality-destinations";

const store = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/lib/panel-store.server", () => ({ kvGet: (k: string) => store.get(k), kvPut: (k: string, v: unknown) => store.set(k, v) }));
vi.mock("@/lib/panel-security", () => ({ getNodeSecret: () => null }));
import { effectiveServerName, updateRealityKeys } from "./reality-keys.server";

describe("REALITY destination settings", () => {
  it("defaults to matching Cloudflare names for 443 and 80", () => {
    expect(DEFAULT_REALITY_DESTS).toEqual([
      { port: 443, dest: "dash.cloudflare.com:443", serverNames: ["dash.cloudflare.com"] },
      { port: 80, dest: "dash.cloudflare.com:80", serverNames: ["dash.cloudflare.com"] },
    ]);
  });
  it("allows custom target ports and derives matching SNI", () => {
    expect(parseRealityDests([{ port: 443, dest: "example.com:8443" }])).toEqual([{ port: 443, dest: "example.com:8443", serverNames: ["example.com"] }]);
    expect(() => parseRealityDests([{ port: 443, dest: "example.com:65536" }])).toThrow();
  });
  it("preserves keys, short IDs and other stored options during destination edits", () => {
    const original = { rev: "saved", privateKey: "a".repeat(43), publicKey: "b".repeat(43), shortId: "a1b2c3d4e5f60718", serverName: "vpn.test", fingerprint: "chrome", extraShortIds: ["0011223344556677"], dest: "", xver: 0, spiderX: "/", maxTimeDiff: 5000, updatedAt: 1 };
    store.set("reality.keys.v1", original);
    const updated = updateRealityKeys({ dests: DEFAULT_REALITY_DESTS, push: true });
    for (const key of ["shortId", "serverName", "extraShortIds", "fingerprint", "spiderX", "maxTimeDiff"] as const) expect(updated[key]).toEqual(original[key]);
    expect(updated.publicKey).toBe("");
    expect(updated).not.toHaveProperty("privateKey");
    expect(store.get("reality.keys.v1")).not.toHaveProperty("privateKey");
    expect(updated.dests).toEqual(DEFAULT_REALITY_DESTS);
    expect(() => updateRealityKeys({ forwardToDest: true, dests: [{ port: 443, dest: "dash.cloudflare.com:80", serverNames: ["dash.cloudflare.com"] }] })).toThrow("TLS target");
  });
  it("always accepts the dest's own hostname, even when stale names are kept", () => {
    // Renaming the dest must not leave serverNames without the name the
    // dest's certificate actually covers — that mismatch is what makes
    // REALITY fall back and clients fail with x509 errors.
    expect(parseRealityDests([{ port: 443, dest: "dashbaord.ghostrelic.com:443", serverNames: ["dash.cloudflare.com"] }]))
      .toEqual([{ port: 443, dest: "dashbaord.ghostrelic.com:443", serverNames: ["dashbaord.ghostrelic.com", "dash.cloudflare.com"] }]);
  });
  it("link SNI comes from the active 443 dest when the configured name is not accepted there", () => {
    const base = { rev: "r", privateKey: "a".repeat(43), publicKey: "b".repeat(43), shortId: "a1b2c3d4e5f60718", fingerprint: "chrome", updatedAt: 1 };
    // Mismatched explicit name: healed to the dest's own hostname.
    expect(effectiveServerName({ ...base, serverName: "dash.cloudflare.com", dests: [{ port: 443, dest: "dashbaord.ghostrelic.com:443", serverNames: ["dashbaord.ghostrelic.com"] }] })).toBe("dashbaord.ghostrelic.com");
    // Matching explicit name is kept.
    expect(effectiveServerName({ ...base, serverName: "dash.cloudflare.com", dests: DEFAULT_REALITY_DESTS })).toBe("dash.cloudflare.com");
    // Blank name with explicit dests uses the dest name; with default dests it stays blank (node domain).
    expect(effectiveServerName({ ...base, serverName: "", dests: [{ port: 443, dest: "example.com:443", serverNames: ["example.com"] }] })).toBe("example.com");
    expect(effectiveServerName({ ...base, serverName: "" })).toBe("");
  });
});