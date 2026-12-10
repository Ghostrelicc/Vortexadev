import { describe, it, expect } from "vitest";
import { evaluateIpViolations, readIpStrike, clearIpStrikes, unbanIpForUser } from "@/lib/ip-strike.server";

const pol = (accountBan: boolean) => ({ accountBan, maxWarnings: 2, graceMins: 60, banMinutes: 60, safeIps: [] as string[] });
const dev = (at: number) => ({ at, nodes: { "n1": at } });

describe("ip strikes", () => {
  it("bans only surplus IP, other account untouched, new IP allowed", () => {
    const t = Date.now();
    const fleetIps = new Map<string, any>([
      ["A", { "1.1.1.1": dev(t - 5000), "2.2.2.2": dev(t - 1000) }],
      ["B", { "1.1.1.1": dev(t) }],
    ]);
    const caps = { A: { limit: 1 }, B: { limit: 1 } } as any;
    const v = evaluateIpViolations({ fleetIps, caps, windowMs: 60000, policy: pol(false), now: t });
    const a = v.find((x) => x.user === "A")!;
    expect(a.ips).toEqual(["1.1.1.1"]);
    expect(a.suspended).toBe(false);
    expect(v.find((x) => x.user === "B")).toBeUndefined();

    // new IP connects to A, old one gone
    const t2 = t + 120_000;
    const f2 = new Map<string, any>([["A", { "3.3.3.3": dev(t2) }], ["B", { "1.1.1.1": dev(t2) }]]);
    const v2 = evaluateIpViolations({ fleetIps: f2, caps, windowMs: 60000, policy: pol(false), now: t2 });
    const a2 = v2.find((x) => x.user === "A")!;
    expect(a2.ips).toEqual(["1.1.1.1"]); // old IP still banned
    expect(a2.suspended).toBe(false);
    expect(v2.find((x) => x.user === "B")).toBeUndefined();

    // cooldown expires -> badge gone
    const t3 = t + 61 * 60_000;
    const v3 = evaluateIpViolations({ fleetIps: f2, caps, windowMs: 60000, policy: pol(false), now: t3 });
    expect(v3.find((x) => x.user === "A")).toBeUndefined();
    clearIpStrikes("A");
  });

  it("account ban ON restricts after maxWarnings, manual clear works", () => {
    const t = Date.now();
    const caps = { C: { limit: 1 } } as any;
    let now = t;
    for (let i = 0; i < 3; i++) {
      const f = new Map<string, any>([["C", { "9.9.9.9": dev(now - 1000), "8.8.8.8": dev(now) }]]);
      evaluateIpViolations({ fleetIps: f, caps, windowMs: 60000, policy: pol(true), now });
      now += 61 * 60_000;
    }
    const row = readIpStrike("C")!;
    expect(row.suspended).toBe(true);
    expect(unbanIpForUser("C", "9.9.9.9")).toBe(true);
    clearIpStrikes("C", true);
    expect(readIpStrike("C")).toBeNull();
  });
});
