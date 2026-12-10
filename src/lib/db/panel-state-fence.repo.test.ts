// @vitest-environment node
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Isolated store on disk; never the machine's real panel data.
const dir = mkdtempSync(join(tmpdir(), "panel-fence-"));
process.env.PANEL_DB_PATH = join(dir, "panel.db");
process.env.PANEL_STATE_PATH = join(dir, "state.json");
delete process.env.PANEL_PG_URL;
delete process.env.DATABASE_URL;
const { loadEntries, loadHistory, saveEntries } = await import("./panel-state.repo.server");

describe("panel database never loses a store to a browser", () => {
  const key = `grvpn.fenceTest.${Date.now()}.v1`;

  it("refuses an outdated save and keeps the server copy", async () => {
    const first = await saveEntries({ [key]: "[1,2,3]" }, [], { base: {} });
    const rev = first.revs[key]!;
    expect(rev).toBeGreaterThan(0);
    const stale = await saveEntries({ [key]: "[]" }, [], { base: { [key]: rev - 1 } });
    expect(stale.rejected).toEqual([key]);
    expect(stale.current[key]).toBe("[1,2,3]");
    expect((await loadEntries([key]))[key]).toBe("[1,2,3]");
  });

  it("an old browser tab without revisions cannot delete it", async () => {
    const res = await saveEntries({}, [key]);
    expect(res.rejected).toEqual([key]);
    expect((await loadEntries([key]))[key]).toBe("[1,2,3]");
  });

  it("an up-to-date delete is allowed and the old copy is kept in history", async () => {
    const revs = (await saveEntries({}, [], { base: {} })).revs;
    const res = await saveEntries({}, [key], { base: { [key]: revs[key]! } });
    expect(res.rejected).toEqual([]);
    expect((await loadEntries([key]))[key]).toBeUndefined();
    const history = await loadHistory(key);
    expect(history[0]?.value).toBe("[1,2,3]");
    expect(history[0]?.reason).toBe("removed");
  });
});
