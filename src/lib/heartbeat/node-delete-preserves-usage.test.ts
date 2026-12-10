// Node deletion must NEVER reduce usage.
//
// Scenario under test (the one the operator described):
//   alice used 20 GB on node-a and 100 GB on node-b  → 120 GB total.
//   node-b is deleted.
//   alice must still read 120 GB, the hourly/all-time fleet buckets must still
//   contain node-b's bytes, and all of that must survive a panel restart
//   (i.e. it must be on disk, not just in memory).

import { describe, expect, it, beforeAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GB = 1024 ** 3;

let dir: string;
let dbPath: string;
let state: typeof import("@/lib/heartbeat/state.server");
let feed: typeof import("@/lib/heartbeat/feed-snapshot.server");
let hourly: typeof import("@/lib/heartbeat/usage-hourly.server");
let purge: typeof import("@/lib/heartbeat/purge.server");
let store: typeof import("@/lib/panel-store.server");

function bucket(t: string, rx: number, tx: number) {
  return {
    t,
    rxBytes: rx,
    txBytes: tx,
    xrayRxBytes: rx,
    xrayTxBytes: tx,
    sshRxBytes: 0,
    sshTxBytes: 0,
    zivpnRxBytes: 0,
    zivpnTxBytes: 0,
  };
}

/** Sum every per-user ledger the dashboard reads, exactly like the UI does. */
function totalFor(user: string): number {
  let sum = 0;
  for (const ledger of Object.values(feed.readUserTotals())) sum += ledger[user] ?? 0;
  return sum;
}

function fleetAllTime(): number {
  let sum = 0;
  for (const b of hourly.readRetiredHourly()) sum += b.rxBytes + b.txBytes;
  for (const perNode of state.nodeHourly.values())
    for (const b of Object.values(perNode)) sum += b.rxBytes + b.txBytes;
  return sum;
}

/** Read the durable rows back out of the panel DB — this is what a restart
 *  would rehydrate from. */
function diskState() {
  store.persist.checkpoint();
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const userTotals: Record<string, Record<string, number>> = {};
  for (const r of db.prepare("SELECT node_id, username, bytes FROM user_totals").all() as any[]) {
    (userTotals[r.node_id] ??= {})[r.username] = Number(r.bytes);
  }
  const userTotalsByProto: Record<string, Record<string, any>> = {};
  for (const r of db.prepare("SELECT node_id, username, xray, ssh, zivpn FROM user_totals_by_proto").all() as any[]) {
    (userTotalsByProto[r.node_id] ??= {})[r.username] = { xray: Number(r.xray), ssh: Number(r.ssh), zivpn: Number(r.zivpn) };
  }
  const nodeHourly: Record<string, boolean> = {};
  for (const r of db.prepare("SELECT DISTINCT node_id FROM node_hourly").all() as any[]) nodeHourly[r.node_id] = true;
  const retiredHourly = (db.prepare("SELECT json FROM retired_hourly").all() as any[]).map((r) => JSON.parse(String(r.json)));
  db.close();
  return { userTotals, userTotalsByProto, nodeHourly, retiredHourly };
}

beforeAll(async () => {
  process.env.GRVPN_ALLOW_INSECURE_DEV = "1";
  process.env.NODE_ENV = "test";
  dir = mkdtempSync(join(tmpdir(), "node-delete-"));
  dbPath = join(dir, "panel.db");
  process.env.PANEL_DB_PATH = dbPath;
  process.env.PANEL_STATE_PATH = join(dir, "panel-state.json");
  delete process.env.DATABASE_URL;

  state = await import("@/lib/heartbeat/state.server");
  feed = await import("@/lib/heartbeat/feed-snapshot.server");
  hourly = await import("@/lib/heartbeat/usage-hourly.server");
  purge = await import("@/lib/heartbeat/purge.server");
  store = await import("@/lib/panel-store.server");

  // Seed: alice 20 GB on node-a, 100 GB on node-b (plus bob 5 GB on node-b).
  for (const [node, ledger] of [
    ["node-a", { alice: 20 * GB }],
    ["node-b", { alice: 100 * GB, bob: 5 * GB }],
  ] as const) {
    state.userTotals.set(node, { ...ledger });
    store.persist.saveUserTotals(node, { ...ledger });
    const proto = Object.fromEntries(
      Object.entries(ledger).map(([u, v]) => [u, { xray: v, ssh: 0, zivpn: 0 }]),
    );
    state.userTotalsByProto.set(node, proto as any);
    store.persist.saveUserTotalsByProto(node, proto as any);
  }

  // Hourly buckets: node-b contributed 100 GB across two hours.
  const bBuckets = {
    "2026-08-11T10:00": bucket("2026-08-11T10:00", 40 * GB, 10 * GB),
    "2026-08-11T11:00": bucket("2026-08-11T11:00", 40 * GB, 10 * GB),
  };
  state.nodeHourly.set("node-a", {
    "2026-08-11T10:00": bucket("2026-08-11T10:00", 15 * GB, 5 * GB),
  } as any);
  state.nodeHourly.set("node-b", bBuckets as any);
  for (const [k, b] of Object.entries(bBuckets)) store.persist.saveNodeHourly("node-b", k, b as any);
});

describe("deleting a node preserves usage", () => {
  it("keeps per-user bytes, hourly/all-time buckets and survives a restart", async () => {
    expect(totalFor("alice")).toBe(120 * GB);
    const allTimeBefore = fleetAllTime();

    const res = await purge.purgeUsage(
      new Request("http://panel/api/public/usage-reset", {
        method: "POST",
        body: JSON.stringify({ nodeId: "node-b" }),
      }),
    );
    expect(res.status).toBeLessThan(400);

    // 1. The node itself is gone.
    expect(state.userTotals.has("node-b")).toBe(false);
    expect(state.nodeHourly.has("node-b")).toBe(false);
    expect(state.beats.has("node-b")).toBe(false);

    // 2. Nobody lost a byte. 120 GB stays 120 GB (not 20 GB).
    expect(totalFor("alice")).toBe(120 * GB);
    expect(totalFor("bob")).toBe(5 * GB);
    const retired = feed.readUserTotals()["node-b#retired"];
    expect(retired?.alice).toBe(100 * GB);
    // per-protocol ledger moved too
    expect(feed.readUserTotalsByProto()["node-b#retired"]?.alice?.xray).toBe(100 * GB);

    // 3. Hourly → all-time fleet buckets keep node-b's contribution.
    expect(fleetAllTime()).toBe(allTimeBefore);
    const retiredBuckets = hourly.readRetiredHourly();
    expect(retiredBuckets.reduce((s, b) => s + b.rxBytes + b.txBytes, 0)).toBe(100 * GB);

    // 4. Restart safety: it is all on disk under the retired key, and the live
    //    node rows are gone, so a rehydrate cannot resurrect or lose anything.
    const disk = diskState();
    expect(disk.userTotals["node-b"]).toBeUndefined();
    expect(disk.nodeHourly["node-b"]).toBeUndefined();
    expect(disk.userTotals["node-b#retired"].alice).toBe(100 * GB);
    expect(disk.userTotalsByProto["node-b#retired"].alice.xray).toBe(100 * GB);
    const diskRetiredHourly = disk.retiredHourly;
    expect(diskRetiredHourly.reduce((s, b) => s + b.rxBytes + b.txBytes, 0)).toBe(100 * GB);
  });

  it("FAIL TEST: a second delete of the same node must not double-count or drop", async () => {
    const before = totalFor("alice");
    const allTimeBefore = fleetAllTime();
    await purge.purgeUsage(
      new Request("http://panel/api/public/usage-reset", {
        method: "POST",
        body: JSON.stringify({ nodeId: "node-b" }),
      }),
    );
    expect(totalFor("alice")).toBe(before);
    expect(fleetAllTime()).toBe(allTimeBefore);
  });

  it("FAIL TEST: deleting the retired ledger's own key must not wipe it via the node id", async () => {
    // Deleting node-a (a different node) leaves node-b's retired bytes alone.
    await purge.purgeUsage(
      new Request("http://panel/api/public/usage-reset", {
        method: "POST",
        body: JSON.stringify({ nodeId: "node-a" }),
      }),
    );
    expect(totalFor("alice")).toBe(120 * GB);
    expect(feed.readUserTotals()["node-b#retired"]?.alice).toBe(100 * GB);
    expect(feed.readUserTotals()["node-a#retired"]?.alice).toBe(20 * GB);
  });
});
