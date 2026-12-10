import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  displayVersion,
  liveStatus,
  mergeNodeRow,
  noteLiveBeats,
  OFFLINE_AFTER_MS,
  SERVICE_DOWN_SETTLE_MS,
  type NodeRow,
} from "@/lib/nodes-store";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

function row(id: string, patch: Partial<NodeRow> = {}): NodeRow {
  const old = Date.now() - OFFLINE_AFTER_MS - 60_000;
  return {
    id,
    status: "enabled",
    protocols: ["xray"],
    lastSeenAt: old,
    installedAt: old,
    createdAt: old,
    downServices: [],
    ...patch,
  } as NodeRow;
}

describe("node status follows the live feed", () => {
  it("a node whose stored row is stale but that beats on the live feed is online", () => {
    const r = row("local-01");
    expect(liveStatus(r)).toBe("offline");
    noteLiveBeats({ "local-01": { lastSeenAt: Date.now(), services: { xray: { installed: true, running: true } } } });
    expect(liveStatus(r)).toBe("online");
  });

  it("a live beat with a stopped core service goes offline once the fault settles", () => {
    // The first beat only starts the settle clock: agents sample services
    // while restarting, and a single mid-restart sample must not flip the
    // badge red. After the window, the stopped plane still wins over "online".
    noteLiveBeats({ "node-b": { lastSeenAt: Date.now(), services: { xray: { installed: true, running: false } } } });
    const r = row("node-b");
    expect(liveStatus(r)).toBe("online");
    vi.setSystemTime(Date.now() + SERVICE_DOWN_SETTLE_MS);
    expect(liveStatus(r)).toBe("offline");
  });

  it("a node silent on both the registry and the feed stays offline", () => {
    noteLiveBeats({ "node-c": { lastSeenAt: Date.now() - OFFLINE_AFTER_MS - 5_000 } });
    expect(liveStatus(row("node-c"))).toBe("offline");
  });
});

describe("a freshly installed node does not flip back to installing", () => {
  it("stays online when the stored copy still lacks the install stamp but the live feed reports it", () => {
    const now = Date.now();
    const stale = row("fresh-1", { lastSeenAt: now - 2_000, installedAt: null, createdAt: now - 180_000, version: "pending" });
    expect(liveStatus(stale)).toBe("installing");
    noteLiveBeats({ "fresh-1": { lastSeenAt: now, installed: true, version: "2.48.0", services: { xray: { installed: true, running: true } } } });
    expect(liveStatus(stale)).toBe("online");
    expect(displayVersion(stale)).toBe("2.48.0");
    // A later live beat without the install flag cannot undo it.
    noteLiveBeats({ "fresh-1": { lastSeenAt: now + 5_000 } });
    expect(liveStatus({ ...stale, lastSeenAt: now + 5_000 })).toBe("online");
  });

  it("a browser copy saved before install finished cannot erase the server's install stamp", () => {
    const now = Date.now();
    const remote = row("fresh-2", { lastSeenAt: now - 20_000, installedAt: now - 60_000, version: "2.48.0" });
    const local = row("fresh-2", { lastSeenAt: now, installedAt: null, version: "pending" });
    const merged = mergeNodeRow(remote, local);
    expect(merged.installedAt).toBe(now - 60_000);
    expect(merged.version).toBe("2.48.0");
  });
});
