import { describe, expect, it } from "vitest";
import { beatSessionRows, OFFLINE_GRACE_MS, presenceConfirmation, sessionsForUser, type PresenceRow } from "./user-presence-store";
import { PRESENCE_GRACE_MS } from "./connection-freshness";

const candidate: PresenceRow = {
  nodeId: "node-1", accountId: "account-1", user: "alice",
  onlineNodeId: null, lastSeenAt: 10_000, onlineObservedAt: 10_000,
};

describe("live session confirmation", () => {
  it("confirms a continuous server session even while the UI flag is offline", () => {
    const first = presenceConfirmation(undefined, "node-1", 10_000);
    expect(first.confirmed).toBe(false);
    const second = presenceConfirmation(candidate, "node-1", 13_000);
    expect(second).toEqual({ observedAt: 10_000, confirmed: false });
    const third = presenceConfirmation({ ...candidate, lastSeenAt: 13_000 }, "node-1", 16_000);
    expect(third).toEqual({ observedAt: 10_000, confirmed: true });
  });
  it("starts a new candidate after a real observation gap or node change", () => {
    expect(presenceConfirmation(candidate, "node-1", 40_000)).toEqual({ observedAt: 40_000, confirmed: false });
    expect(presenceConfirmation(candidate, "node-2", 16_000).confirmed).toBe(false);
  });
  it("keeps an already-online session online while the node's beat time ages", () => {
    // The node skipped two beats (lastSeenAt 12 s old) but the server still
    // reports the account online: it must not drop back to "checking".
    const live: PresenceRow = { ...candidate, onlineNodeId: "node-1", lastSeenAt: 10_000 };
    expect(presenceConfirmation(live, "node-1", 22_000)).toEqual({ observedAt: 10_000, confirmed: true });
  });
  it("measures candidate continuity on the browser poll clock, not the beat time", () => {
    const pending: PresenceRow = { ...candidate, lastSeenAt: 1_000, candidateAt: 13_000 };
    expect(presenceConfirmation(pending, "node-1", 16_000)).toEqual({ observedAt: 10_000, confirmed: true });
  });
  it("uses the same offline grace as the server snapshot", () => {
    expect(OFFLINE_GRACE_MS).toBe(PRESENCE_GRACE_MS);
  });
  it("joins canonical sessions even when a display name is not available", () => {
    expect(sessionsForUser({ row: candidate }, undefined, undefined, undefined, ["account-1"]))
      .toEqual([candidate]);
    expect(sessionsForUser({ row: candidate }, "alice", undefined, undefined, ["other-account"]))
      .toEqual([]);
  });
});
describe("beat session rows", () => {
  it("keeps Xray users from onlineUsers when the beat also has an SSH session", () => {
    const rows = beatSessionRows({
      sessions: [{ accountId: "ssh-acc", user: "bob", protocol: "ssh", ip: "1.2.3.4" }],
      onlineUsers: ["ssh-acc", "xray-acc"],
    });
    expect(rows.map((r) => r.accountId).sort()).toEqual(["ssh-acc", "xray-acc"]);
  });
  it("does not duplicate a user listed by username in onlineUsers and by id in sessions", () => {
    const rows = beatSessionRows({
      sessions: [{ accountId: "acc-1", user: "alice", protocol: "vless" }],
      onlineUsers: ["alice"],
    });
    expect(rows).toHaveLength(1);
  });
});
