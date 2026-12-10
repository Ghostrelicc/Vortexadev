import { describe, expect, it } from "vitest";
import { mergeAppliedReports, deliveryPendingLabel } from "./node-applied-reports";
import { deliverySummary } from "./node-delivery";
import type { AppliedNodeReport } from "./node-applied.functions";

const pending: AppliedNodeReport = { nodeId: "sg-sin-02", pushed: 0, confirmedAt: 0,
  accountIds: [], users: { xray: [], ssh: [], zivpn: [] }, counts: { xray: 0, ssh: 0, zivpn: 0 }, last: null, mirrored: null };
const confirmed: AppliedNodeReport = { ...pending, pushed: 3, confirmedAt: 1000,
  users: { xray: ["ibrahim-xhttp", "ibrahim-wifi"], ssh: ["vortexa-ibrahim"], zivpn: [] },
  counts: { xray: 2, ssh: 1, zivpn: 0 }, accountIds: ["a1", "a2", "a3"] };

describe("installed-node account acknowledgement", () => {
  it("uses the installed-panel confirmation instead of an empty web-worker report", () => {
    const rows = mergeAppliedReports([pending], [confirmed]);
    expect(deliverySummary(rows[0], [
      { id: "a1", username: "ibrahim-xhttp", protocol: "vless" },
      { id: "a2", username: "ibrahim-wifi", protocol: "vless" },
      { id: "a3", username: "ibrahim", protocol: "ssh" },
    ])).toEqual({ assigned: 3, pushed: 3, failed: 0, pending: 0 });
  });
  it("does not overwrite newer confirmed removal with an older installed set", () => {
    expect(mergeAppliedReports([{ ...pending, confirmedAt: 2000 }], [confirmed])[0].pushed).toBe(0);
  });
  it("does not turn a queued mirror into delivery evidence", () => {
    const mirrored = { ...pending, mirrored: { at: 500, ackedAt: 0, users: confirmed.users, counts: confirmed.counts, accountIds: confirmed.accountIds } };
    expect(deliverySummary(mirrored, [{ id: "a1", protocol: "vless" }]).pushed).toBe(0);
    expect(deliveryPendingLabel(mirrored)).toBe("awaiting node confirmation");
  });
  it("retains a newer acknowledged mirror over an older installed confirmation", () => {
    const newer = { ...pending, mirrored: { at: 2000, ackedAt: 3000, users: confirmed.users, counts: confirmed.counts, accountIds: confirmed.accountIds } };
    const rows = mergeAppliedReports([newer], [confirmed]);
    expect(rows[0]).toBe(newer);
    expect(deliverySummary(rows[0], [{ id: "a1", protocol: "vless" }]).pushed).toBe(1);
    expect(deliveryPendingLabel(rows[0])).toBe("awaiting delivery");
  });
});