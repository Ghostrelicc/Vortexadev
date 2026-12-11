import { describe, expect, it, beforeEach, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { hydrateQuerySnapshot, isJsonSafe, persistQuerySnapshot } from "./query-snapshot";

describe("query snapshot", () => {
  beforeEach(() => localStorage.clear());

  it("refuses to save Map data (JSON would turn it into {})", () => {
    expect(isJsonSafe({ byNode: new Map([["a", 1]]), fleetPushed: 1 })).toBe(false);
    expect(isJsonSafe({ ids: new Set(["a"]) })).toBe(false);
    expect(isJsonSafe({ rows: [{ id: "a", n: 1 }], ok: true, x: null })).toBe(true);
  });

  it("removes old subscription credentials from storage without dropping panel data", () => {
    localStorage.setItem("gr.ui.snapshot.v2", JSON.stringify([
      { key: ["sub-data", "test-token"], data: { password: "example" }, at: Date.now() },
      { key: ["sub-stats", "test-token"], data: { usedBytes: 140 }, at: Date.now() },
      { key: ["accounts"], data: [{ id: "a" }], at: Date.now() },
    ]));
    const client = new QueryClient();
    hydrateQuerySnapshot(client);
    expect(client.getQueryData(["sub-data", "test-token"])).toBeUndefined();
    expect(client.getQueryData(["sub-stats", "test-token"])).toBeUndefined();
    expect(client.getQueryData(["accounts"])).toEqual([{ id: "a" }]);
    expect(localStorage.getItem("gr.ui.snapshot.v2")).not.toContain("test-token");
  });

  it("keeps fresh subscription responses out of the browser snapshot", () => {
    const listenerSpy = vi.spyOn(window, "addEventListener");
    vi.useFakeTimers();
    try {
      const client = new QueryClient();
      persistQuerySnapshot(client);
      client.setQueryData(["sub-data", "test-token"], { password: "example" });
      client.setQueryData(["sub-stats", "test-token"], { usedBytes: 140 });
      client.setQueryData(["accounts"], [{ id: "a" }]);
      vi.advanceTimersByTime(1500);
      expect(localStorage.getItem("gr.ui.snapshot.v2")).toContain("accounts");
      expect(localStorage.getItem("gr.ui.snapshot.v2")).not.toContain("test-token");
    } finally {
      for (const [event, listener] of listenerSpy.mock.calls) {
        if (event === "pagehide") window.removeEventListener(event, listener);
      }
      listenerSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("ignores and removes the old v1 snapshot that crashed the Nodes page", () => {
    localStorage.setItem(
      "gr.ui.snapshot.v1",
      JSON.stringify([{ key: ["node-applied-report"], data: { byNode: {}, fleetPushed: 0 }, at: Date.now() }]),
    );
    const client = new QueryClient();
    hydrateQuerySnapshot(client);
    expect(client.getQueryData(["node-applied-report"])).toBeUndefined();
    expect(localStorage.getItem("gr.ui.snapshot.v1")).toBeNull();
  });
});

describe("query snapshot survives a panel update/restart", () => {
  beforeEach(() => localStorage.clear());

  const save = (entries: Array<{ key: unknown[]; data: unknown; at: number }>) =>
    localStorage.setItem("gr.ui.snapshot.v2", JSON.stringify(entries));

  it("paints accounts saved 2 hours ago on the next login", () => {
    save([{ key: ["accounts"], data: [{ id: "a" }], at: Date.now() - 2 * 60 * 60_000 }]);
    const client = new QueryClient();
    hydrateQuerySnapshot(client);
    expect(client.getQueryData(["accounts"])).toEqual([{ id: "a" }]);
  });

  it("paints dashboard traffic saved 10 minutes ago instead of zeros", () => {
    save([{ key: ["traffic", "24h"], data: { total: 5 }, at: Date.now() - 10 * 60_000 }]);
    const client = new QueryClient();
    hydrateQuerySnapshot(client);
    expect(client.getQueryData(["traffic", "24h"])).toEqual({ total: 5 });
  });

  it("does not paint traffic older than 30 minutes", () => {
    save([{ key: ["traffic", "24h"], data: { total: 5 }, at: Date.now() - 31 * 60_000 }]);
    const client = new QueryClient();
    hydrateQuerySnapshot(client);
    expect(client.getQueryData(["traffic", "24h"])).toBeUndefined();
  });

  it("never paints live presence from disk", () => {
    save([{ key: ["presence"], data: { online: 3 }, at: Date.now() }]);
    const client = new QueryClient();
    hydrateQuerySnapshot(client);
    expect(client.getQueryData(["presence"])).toBeUndefined();
  });

  it("keeps the browser copy older than the old 5-minute limit", async () => {
    const { purgeStalePanelStorage } = await import("./panel-storage");
    localStorage.setItem("grvpn.localStamp.v1", String(Date.now() - 60 * 60_000));
    localStorage.setItem("grvpn.plans.v1", "[1]");
    expect(purgeStalePanelStorage()).toBe(false);
    expect(localStorage.getItem("grvpn.plans.v1")).toBe("[1]");
  });
});
