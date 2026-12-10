import { describe, expect, it } from "vitest";
import { mergeBeatViews } from "@/lib/agent-beats.server";
import type { Entry } from "@/lib/heartbeat/types";

const beat = (lastSeenAt: number, nicOut = 100) => ({ lastSeenAt, nicOut, onlineUsers: ["a"] }) as unknown as Entry;

describe("mergeBeatViews", () => {
  it("adds nodes that only the agent received", () => {
    const now = 1_000_000;
    const out = mergeBeatViews({}, { "sg-sin-01": beat(now - 1000) }, now);
    expect((out["sg-sin-01"] as unknown as { nicOut: number }).nicOut).toBe(100);
  });
  it("keeps the newer local report", () => {
    const now = 1_000_000;
    const out = mergeBeatViews({ n: beat(now - 500, 7) }, { n: beat(now - 5000, 9) }, now);
    expect((out.n as unknown as { nicOut: number }).nicOut).toBe(7);
  });
  it("zeroes live figures of a stale agent report", () => {
    const now = 1_000_000;
    const out = mergeBeatViews({}, { n: beat(now - 60_000) }, now) as unknown as Record<string, { nicOut: number; onlineUsers: string[] }>;
    expect(out.n.nicOut).toBe(0);
    expect(out.n.onlineUsers).toEqual([]);
  });
});
