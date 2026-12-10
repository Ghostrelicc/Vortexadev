import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  downServicesOf,
  isNodeUp,
  liveStatus,
  SERVICE_DOWN_SETTLE_MS,
  type NodeRow,
} from "@/lib/nodes-store";
import { liveStatusOf } from "@/lib/fleet-math";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

function row(patch: Partial<NodeRow> = {}): NodeRow {
  return {
    id: "node-a",
    status: "enabled",
    protocols: ["xray"],
    lastSeenAt: Date.now(),
    installedAt: Date.now(),
    createdAt: Date.now(),
    downServices: [],
    ...patch,
  } as NodeRow;
}

describe("node health", () => {
  it("marks a reachable node offline when a required service stays stopped", () => {
    const value = row({ id: "health-node-a", downServices: ["xray"] });
    // Beats sample services mid-restart, so the badge waits out the settle
    // window before it turns red rather than flickering on one bad sample.
    expect(liveStatus(value)).toBe("online");
    vi.setSystemTime(Date.now() + SERVICE_DOWN_SETTLE_MS);
    expect(liveStatus(value)).toBe("offline");
    expect(isNodeUp(liveStatus(value))).toBe(false);
    expect(liveStatusOf(value)).toBe("offline");
  });

  it("marks the master offline when one of its services stays stopped", () => {
    const master = row({ id: "health-master", isMaster: true, downServices: ["nginx"] });
    expect(liveStatus(master)).toBe("online");
    vi.setSystemTime(Date.now() + SERVICE_DOWN_SETTLE_MS);
    expect(liveStatus(master)).toBe("offline");
    expect(liveStatusOf(master)).toBe("offline");
  });

  it("restarts the settle window when a different service fails", () => {
    const first = row({ id: "health-node-b", downServices: ["xray"] });
    expect(liveStatus(first)).toBe("online");
    vi.setSystemTime(Date.now() + SERVICE_DOWN_SETTLE_MS - 1_000);
    // The xray fault is still new: the badge has not gone red yet.
    expect(liveStatus(first)).toBe("online");
    // nginx failing as well is a new fault, not an extension of the old one.
    const second = { ...first, downServices: ["nginx", "xray"] };
    expect(liveStatus(second)).toBe("online");
    vi.setSystemTime(Date.now() + SERVICE_DOWN_SETTLE_MS);
    expect(liveStatus(second)).toBe("offline");
  });

  it("uses only installed and stopped services as the offline reason", () => {
    expect(downServicesOf({
      xray: { installed: true, running: false },
      nginx: { installed: true, running: true },
      zivpn: { installed: false, running: false },
    })).toEqual(["xray"]);
  });
});
