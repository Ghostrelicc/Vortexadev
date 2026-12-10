import { beforeEach, describe, expect, it } from "vitest";
import { canonicalizeBeat, resetIdentityIndex } from "@/lib/heartbeat/account-identity.server";
import { userSets } from "@/lib/heartbeat/state.server";
import type { Beat } from "@/lib/heartbeat/types";

const UUID = "b76b9c4f-be3b-4049-a3c5-1badc1f5fda9";

describe("heartbeat account identity", () => {
  beforeEach(() => {
    userSets.clear();
    resetIdentityIndex();
    userSets.set("local-01", {
      rev: "1",
      at: Date.now(),
      users: {
        xray: [{ accountId: UUID, username: "vless-53685700", uuid: "cred-uuid" }],
        ssh: [],
        zivpn: [],
        policy: null,
      },
    });
  });

  it("keeps uuid-keyed telemetry as-is (no legacy username aliasing)", () => {
    const beat: Beat = {
      nodeId: "local-01",
      onlineUsers: [UUID],
      userDelta: { [UUID]: 100 },
      userTotalsByProto: { [UUID]: { xray: 501 } },
    };
    canonicalizeBeat(beat);
    expect(beat.onlineUsers).toEqual([UUID]);
    expect(beat.userDelta).toEqual({ [UUID]: 100 });
    expect(beat.userTotalsByProto?.[UUID]?.xray).toBe(501);
  });

  it("resolves a uuid-only session back to the display username", () => {
    const beat: Beat = { nodeId: "local-01", sessions: [{ user: UUID, accountId: UUID }] };
    canonicalizeBeat(beat);
    expect(beat.sessions?.[0]).toMatchObject({ accountId: UUID, user: "vless-53685700" });
  });
});
