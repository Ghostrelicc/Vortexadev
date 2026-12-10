import { describe, expect, it, vi, beforeEach } from "vitest";

let push: ((d: any) => void) | null = null;
vi.mock("./ws-feed", () => ({
  subscribeWSFeed: (cb: (d: any) => void) => { push = cb; return () => {}; },
  isWSConnected: () => true,
  onWSStatusChange: () => () => {},
}));

describe("live feed after a panel restart", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
  });

  it("adopts a full snapshot whose rev restarted lower", async () => {
    const feed = await import("./node-feed");
    await feed.getFeed();
    push!({ rev: 900, beats: { n1: { lastSeenAt: 1 } }, userTotals: { n1: { a: 10 } } });
    expect(feed.peekFeed().userTotals.n1.a).toBe(10);
    // Panel restarted: its counter starts again from 3.
    push!({ rev: 3, beats: { n1: { lastSeenAt: 2 } }, userTotals: { n1: { a: 25 } } });
    expect(feed.peekFeed().rev).toBe(3);
    expect(feed.peekFeed().userTotals.n1.a).toBe(25);
    // Following frames from the new process are accepted normally.
    push!({ rev: 4, beats: {}, userTotals: { n1: { a: 30 } } });
    expect(feed.peekFeed().userTotals.n1.a).toBe(30);
  });

  it("still ignores an older partial frame", async () => {
    const feed = await import("./node-feed");
    const before = feed.peekFeed().rev;
    push!({ rev: 1, presence: {} });
    expect(feed.peekFeed().rev).toBe(before);
  });
});
