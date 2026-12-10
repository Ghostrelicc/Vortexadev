import { describe, expect, it } from "vitest";
import { pickHistory } from "@/lib/user-series-store";

const GIB = 1024 ** 3;
const rows = (down: number, up = 0) => [{ t: "2026-11-13T00:00:00Z", rxBytes: up, txBytes: down }];

describe("account traffic history choice", () => {
  it("never shows node history that is larger than lifetime usage", () => {
    const node = rows(30_000 * GIB, 1_400 * GIB);
    const panel = rows(1.4 * GIB, 0.1 * GIB);
    const pick = pickHistory(node, panel, 1.58 * GIB);
    expect(pick.fromNode).toBe(false);
    expect(pick.rows).toBe(panel);
  });

  it("uses the more complete history when both fit within lifetime usage", () => {
    const node = rows(1.5 * GIB);
    const panel = rows(0.5 * GIB);
    expect(pickHistory(node, panel, 1.58 * GIB).fromNode).toBe(true);
  });

  it("allows node history when no lifetime figure is known yet", () => {
    expect(pickHistory(rows(5 * GIB), rows(0), 0).fromNode).toBe(true);
  });
});
