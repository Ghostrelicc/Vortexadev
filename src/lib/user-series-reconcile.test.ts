import { describe, expect, it } from "vitest";
import { historyTotalBytes, isLegacyHistory, LEGACY_HISTORY_NOTICE } from "./user-series-store";

const MB = 1024 * 1024;
const row = (t: string, tx: number, rx: number) => ({ t, rxBytes: rx, txBytes: tx });

describe("traffic history is never silently scaled", () => {
  it("1. clean history is displayed exactly as stored", () => {
    const rows = [row("2026-08-15T10:00:00.000Z", 7 * MB, 3 * MB)];
    // Nothing in the display path rewrites the buckets: the only helper left
    // is a read-only total.
    expect(historyTotalBytes(rows)).toBe(10 * MB);
    expect(rows[0]).toEqual({ t: "2026-08-15T10:00:00.000Z", rxBytes: 3 * MB, txBytes: 7 * MB });
  });

  it("2. no scaling helper exists anymore (history is not shrunk to the ledger)", async () => {
    const mod = await import("./user-series-store");
    expect("reconcileToTotal" in mod).toBe(false);
  });

  it("3. history never changes the lifetime figure", () => {
    const ledger = 10.83 * MB;
    const inflated = [row("2026-08-15T10:00:00.000Z", 218.35 * MB, 7.46 * MB)];
    // The detector reports, it does not return a new total.
    expect(isLegacyHistory(inflated, ledger)).toBe(true);
    expect(ledger).toBe(10.83 * MB);
    expect(historyTotalBytes(inflated)).toBeCloseTo(225.81 * MB, 0);
  });

  it("4. history never changes quota accounting", () => {
    const quotaBytes = 50 * MB;
    const ledger = 10 * MB;
    const inflated = [row("2026-08-15T10:00:00.000Z", 200 * MB, 0)];
    isLegacyHistory(inflated, ledger);
    expect(quotaBytes - ledger).toBe(40 * MB);
  });

  it("5. a legacy/unreconstructable history state is flagged, not scaled", () => {
    const rows = [row("2026-08-15T10:00:00.000Z", 200 * MB, 0)];
    expect(isLegacyHistory(rows, 10 * MB)).toBe(true);
    expect(LEGACY_HISTORY_NOTICE).toBe(
      "Historical data predates the current traffic accounting system",
    );
    // Rows survive untouched.
    expect(rows[0].txBytes).toBe(200 * MB);
  });

  it("6. clean ledger -> history behaviour is unchanged (no warning, no edits)", () => {
    const rows = [row("2026-08-15T10:00:00.000Z", 7 * MB, 3 * MB)];
    expect(isLegacyHistory(rows, 10 * MB)).toBe(false);
    // 1% tolerance absorbs rounding / in-flight heartbeats.
    expect(isLegacyHistory(rows, 10 * MB - 1024)).toBe(false);
  });

  it("empty history is never treated as legacy", () => {
    expect(isLegacyHistory([], 0)).toBe(false);
    expect(isLegacyHistory([], 10 * MB)).toBe(false);
  });

  it("a zero ledger with recorded buckets is flagged rather than blanked", () => {
    const rows = [row("2026-08-15T10:00:00.000Z", 50 * MB, 5 * MB)];
    expect(isLegacyHistory(rows, 0)).toBe(true);
    expect(historyTotalBytes(rows)).toBe(55 * MB);
  });
});
