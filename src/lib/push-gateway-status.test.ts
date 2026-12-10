import { describe, expect, it } from "vitest";
import { isGatewayStatus } from "./nodes-store";

describe("isGatewayStatus", () => {
  it("treats Cloudflare 521 as a proxy error, not a push answer", () => {
    expect(isGatewayStatus(521)).toBe(true);
    expect(isGatewayStatus(502)).toBe(true);
  });
  it("keeps real panel answers", () => {
    expect(isGatewayStatus(200)).toBe(false);
    expect(isGatewayStatus(404)).toBe(false);
    expect(isGatewayStatus(500)).toBe(false);
  });
});
