import { describe, expect, it } from "vitest";
import { isRealityKey, isFullRealityShortId } from "./reality-validation";

describe("full-strength REALITY material", () => {
  it("accepts the complete 32-byte X25519 representation, not oversized keys", () => {
    expect(isRealityKey("OuIYnViuKQCHZ7w3PvE5GqjPEHj755ltmSpZ0NRH2EI")).toBe(true);
    expect(isRealityKey("a".repeat(42))).toBe(false);
    expect(isRealityKey("a".repeat(44))).toBe(false);
  });
  it("uses the maximum supported eight-byte short ID", () => {
    expect(isFullRealityShortId("a1b2c3d4e5f60718")).toBe(true);
    expect(isFullRealityShortId("a1b2")).toBe(false);
    expect(isFullRealityShortId("a".repeat(18))).toBe(false);
  });
});