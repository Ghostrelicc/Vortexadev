import { describe, expect, it } from "vitest";
import { fenceWrite, shouldArchive } from "./panel-state-fence";

describe("panel-state write fence", () => {
  it("allows a save based on the revision the server holds", () => {
    expect(fenceWrite({ serverRev: 7, hasBase: true, baseRev: 7, next: '[{"id":1}]' })).toBe("allow");
  });

  it("refuses a save from a browser that never saw the latest server copy", () => {
    expect(fenceWrite({ serverRev: 8, hasBase: true, baseRev: 7, next: '[{"id":1}]' })).toBe("stale");
    expect(fenceWrite({ serverRev: 8, hasBase: true, baseRev: undefined, next: "[]" })).toBe("stale");
  });

  it("refuses a delete from a browser that never saw the latest server copy", () => {
    expect(fenceWrite({ serverRev: 3, hasBase: true, baseRev: 2, next: null })).toBe("stale");
  });

  it("allows seeding a store the server does not have yet", () => {
    expect(fenceWrite({ serverRev: undefined, hasBase: true, baseRev: undefined, next: "[1]" })).toBe("allow");
  });

  it("an old browser tab can never empty or delete a store holding data", () => {
    expect(fenceWrite({ serverRev: 4, serverValue: "[1,2]", hasBase: false, baseRev: undefined, next: "[]" })).toBe("stale");
    expect(fenceWrite({ serverRev: 4, serverValue: "[1,2]", hasBase: false, baseRev: undefined, next: null })).toBe("stale");
    expect(fenceWrite({ serverRev: 4, serverValue: "[1,2]", hasBase: false, baseRev: undefined, next: "[1,2,3]" })).toBe("allow");
  });

  it("keeps the previous copy when a save removes or shrinks a store", () => {
    expect(shouldArchive("[1,2,3]", "[1]")).toBe(true);
    expect(shouldArchive("[1,2,3]", null)).toBe(true);
    expect(shouldArchive("[1]", "[1,2]")).toBe(false);
    expect(shouldArchive("[]", null)).toBe(false);
  });
});
