import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/panel-store.server", () => ({ kvGet: () => null, kvPut: () => true }));
vi.mock("@/lib/node-tombstone.server", () => ({ isNodeTombstoned: () => false }));

import { foldBeatsIntoRegistry } from "@/lib/node-registry-sync.server";

const FP_A = "a".repeat(64);
const FP_B = "b".repeat(64);
const now = 1_800_000_000_000;

describe("server-owned node registry sync", () => {
  it("never replaces an existing certificate pin from a heartbeat", () => {
    const rows = [{ id: "sg-sin-01", mTlsFingerprint: FP_A, lastSeenAt: now - 60_000 }];
    const { rows: next } = foldBeatsIntoRegistry(rows, { "sg-sin-01": { lastSeenAt: now, fingerprint: FP_B } }, { now });
    expect(next[0].mTlsFingerprint).toBe(FP_A);
  });

  it("fills an empty pin on first enrollment", () => {
    const rows = [{ id: "sg-sin-01", mTlsFingerprint: "", lastSeenAt: 0 }];
    const { rows: next } = foldBeatsIntoRegistry(rows, { "sg-sin-01": { lastSeenAt: now, fingerprint: FP_B } }, { now });
    expect(next[0].mTlsFingerprint).toBe(FP_B);
  });

  it("keeps a node disabled for its NIC data cap even while it beats", () => {
    const rows = [{ id: "de-fra-01", status: "disabled", lastError: "NIC quota reached: 1000 GiB / 1000 GiB — node disabled" }];
    const { rows: next } = foldBeatsIntoRegistry(rows, { "de-fra-01": { lastSeenAt: now, installed: true } }, { now });
    expect(next[0].status).toBe("disabled");
  });

  it("keeps an operator-stopped node disabled while updating live facts", () => {
    const rows = [{ id: "n1", status: "disabled", statusEditedAt: now - 60_000, lastError: "Stopped by operator" }];
    const { rows: next } = foldBeatsIntoRegistry(rows, { n1: { lastSeenAt: now, installed: true } }, { now });
    expect(next[0]).toMatchObject({ status: "disabled", lastError: "Stopped by operator", lastSeenAt: now });
  });

  it("does not rediscover a deleted node", () => {
    const { rows: next } = foldBeatsIntoRegistry([], { "x-1": { lastSeenAt: now, installed: true } }, { now, isDeleted: () => true });
    expect(next).toHaveLength(0);
  });

  it("discovers a new installed node as provisioned", () => {
    const { rows: next, changed } = foldBeatsIntoRegistry([], { "it-mil-02": { lastSeenAt: now, installed: true } }, { now });
    expect(changed).toBe(true);
    expect(next[0]).toMatchObject({ id: "it-mil-02", provisioned: true, installedAt: now });
  });

  it("never blanks an admin-set domain", () => {
    const rows = [{ id: "n1", vpnDomain: "vpn.example.com", lastSeenAt: now - 60_000 }];
    const { rows: next } = foldBeatsIntoRegistry(rows, { n1: { lastSeenAt: now, vpnDomain: "other.example.com" } }, { now });
    expect(next[0].vpnDomain).toBe("vpn.example.com");
  });
});

import { mergeSelfBenches } from "@/lib/node-registry-sync.server";
import { pickEventsToForward } from "@/lib/node-events-forward.server";
import { isNotDurableKey } from "@/lib/panel-retention";

describe("server harvests node self-benchmarks", () => {
  it("stores a newer finished result and ignores a running one", () => {
    const t = mergeSelfBenches({}, {
      a: { bench: { ok: true, measuredAt: 100, downMbps: 900, upMbps: 800 } },
      b: { bench: { state: "running", measuredAt: 100, downMbps: 1 } },
    }, now);
    expect(t.table.a.bench?.downMbps).toBe(900);
    expect(t.table.b).toBeUndefined();
  });
  it("does not replace a newer saved result with an older one", () => {
    const cur = { a: { bench: { ok: true, measuredAt: 200, downMbps: 500 }, history: [] } };
    const t = mergeSelfBenches(cur, { a: { bench: { ok: true, measuredAt: 100, downMbps: 900 } } }, now);
    expect(t.changed).toBe(false);
    expect(t.table.a.bench?.downMbps).toBe(500);
  });
});

describe("server forwards node events to Telegram once", () => {
  it("skips events already sent and events older than 30 minutes", () => {
    const events = [
      { id: "1", nodeId: "n", kind: "service.down", ts: now - 1000 },
      { id: "2", nodeId: "n", kind: "disk.pressure", ts: now - 31 * 60_000 },
      { id: "3", nodeId: "n", kind: "service.up", ts: now - 1000 },
    ];
    const { fresh } = pickEventsToForward(events, new Set(["3"]), now);
    expect(fresh.map((e) => e.id)).toEqual(["1"]);
  });
});

describe("browser-derived values are never stored on the server", () => {
  it("ignores browser activity/counter samples", () => {
    expect(isNotDurableKey("gr.user.activity.v1")).toBe(true);
    expect(isNotDurableKey("gr.fleet.history.last.v2")).toBe(true);
    expect(isNotDurableKey("grvpn.nodes.v1")).toBe(false);
  });
});
