import { describe, expect, it } from "vitest";
import { installIdentityAction } from "./panel-storage";

describe("install UUID check", () => {
  it("wipes browser data when the server UUID differs (fresh reinstall)", () => {
    expect(installIdentityAction("new-uuid", "old-uuid", true)).toBe("wipe");
  });
  it("keeps browser data when the UUID is unchanged (keep old data)", () => {
    expect(installIdentityAction("same-uuid", "same-uuid", true)).toBe("keep");
  });
  it("a brand-new browser with nothing stored just adopts the UUID", () => {
    expect(installIdentityAction("uuid", null, false)).toBe("adopt");
  });
  it("wipes data cached before any UUID was recorded", () => {
    expect(installIdentityAction("uuid", null, true)).toBe("wipe");
  });
});
