import { describe, it, expect, vi, afterEach } from "vitest";
import { liveStatus, SERVICE_DOWN_SETTLE_MS, type NodeRow } from "./nodes-store";

const base = (down: string[]): NodeRow =>
  ({ id: "n-settle", status: "online", lastSeenAt: Date.now(), installedAt: 1, createdAt: 1, downServices: down } as unknown as NodeRow);

afterEach(() => vi.useRealTimers());

describe("service-down settle window", () => {
  it("one beat with xray stopped keeps the node online", () => {
    expect(liveStatus(base(["xray"]))).toBe("online");
    expect(liveStatus(base([]))).toBe("online");
  });
  it("xray stopped for 30s turns the node offline", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    expect(liveStatus(base(["xray"]))).toBe("online");
    vi.setSystemTime(1_000_000 + SERVICE_DOWN_SETTLE_MS);
    expect(liveStatus(base(["xray"]))).toBe("offline");
  });
});
