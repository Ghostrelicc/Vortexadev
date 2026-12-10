import { expect, it } from "vitest";
import { mayEnrollPin } from "./node-pin-policy";
it("accepts first enrollment and same identity but never silently rotates trust", () => {
  expect(mayEnrollPin(undefined, "a".repeat(64))).toBe(true);
  expect(mayEnrollPin("a".repeat(64), "A".repeat(64))).toBe(true);
  expect(mayEnrollPin("a".repeat(64), "b".repeat(64))).toBe(false);
});