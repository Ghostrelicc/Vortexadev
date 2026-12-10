import { describe, expect, it } from "vitest";
import { SEP, tableFromLive } from "./fleet-ips-shared.server";

describe("shared per-IP telemetry", () => {
  it("restores measurements on a replica with no local device state", () => {
    const table = tableFromLive([`203.0.113.10${SEP}node-a${SEP}ssh`, "100000"],
      [`203.0.113.10${SEP}node-a`, JSON.stringify({ conns: 2, up: 0, down: 1024 })], 25000);
    expect(table["203.0.113.10"]?.bytes?.["node-a"]).toEqual({ up: 0, down: 1024 });
    expect(table["203.0.113.10"]?.conns?.["node-a"]).toBe(2);
  });
  it("ignores measurements for a retracted node", () => {
    const table = tableFromLive([`203.0.113.10${SEP}node-b${SEP}ssh`, "100000"],
      [`203.0.113.10${SEP}node-a`, '{"conns":2,"down":1024}',
       `203.0.113.10${SEP}node-b`, '{"conns":3,"down":2048}'], 25000);
    expect(table["203.0.113.10"]?.bytes).toEqual({ "node-b": { down: 2048 } });
  });
});