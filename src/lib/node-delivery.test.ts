import { describe, expect, it } from "vitest";
import { sshLoginName } from "./ssh-login";
import { accountDelivery, deliverySummary } from "./node-delivery";
import type { AppliedNodeReport } from "./node-applied.functions";

const report: AppliedNodeReport = { nodeId: "node-a", pushed: 1, confirmedAt: 100, accountIds: ["acct-a"], users: { xray: ["ibrahim-wifi"], ssh: [], zivpn: [] }, counts: { xray: 1, ssh: 0, zivpn: 0 }, mirrored: null, last: null };
describe("account delivery indicator", () => {
  it("shows a confirmed account pushed despite username casing", () => {
    expect(accountDelivery(report, { id: "acct-a", username: "Ibrahim-Wifi", protocol: "vless" })).toBe("pushed");
  });
  it("does not count an Xray confirmation as an SSH delivery", () => {
    expect(deliverySummary(report, [{ username: "ibrahim-wifi", protocol: "vless" }, { username: "ibrahim-wifi", protocol: "ssh" }])).toEqual({ assigned: 2, pushed: 1, failed: 0, pending: 1 });
  });
  it("uses the newer acknowledged set instead of unioning deleted users", () => {
    const next = { ...report, mirrored: { at: 200, ackedAt: 300, accountIds: ["acct-b"], users: { xray: ["new-user"], ssh: [], zivpn: [] }, counts: { xray: 1, ssh: 0, zivpn: 0 } } };
    expect(accountDelivery(next, { username: "ibrahim-wifi", protocol: "vless" })).toBe("pending");
    expect(accountDelivery(next, { username: "new-user", protocol: "vless" })).toBe("pushed");
  });
  it("matches an SSH account by its node login handle", () => {
    const ssh = { ...report, accountIds: [], users: { xray: [], ssh: [sshLoginName("ibrahim")], zivpn: [] } };
    expect(accountDelivery(ssh, { username: "ibrahim", protocol: "ssh" })).toBe("pushed");
  });
  it("uses the current SSH login namespace for imported usernames", () => {
    expect(sshLoginName("vortexa-username")).toBe("newbarnd-username");
    const login = sshLoginName("a".repeat(80));
    expect(login).toHaveLength(32);
    expect(sshLoginName(login)).toBe(login);
  });
  it("counts a confirmed account id as delivered even if the name differs", () => {
    expect(accountDelivery(report, { id: "acct-a", username: "renamed", protocol: "vless" })).toBe("pushed");
  });
  it("does not label an unavailable report as a failed delivery", () => {
    expect(accountDelivery(undefined, { username: "ibrahim-wifi" })).toBe("unknown");
  });
  it("keeps a confirmed account pushed after a failed retry", () => {
    expect(accountDelivery({ ...report, last: { ok: false, applied: false, mirrored: false, held: false, at: 200, detail: "unreachable", counts: report.counts } }, { username: "ibrahim-wifi", protocol: "vless" })).toBe("pushed");
  });
});