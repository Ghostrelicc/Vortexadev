// The VPS panel agent answers node heartbeats from its own stored set. The web
// panel must mirror every pushed set there (same revision, WireGuard included),
// otherwise the next heartbeat replaces the push and WireGuard peers vanish.
import { afterEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ path: string; body: any }> = [];
vi.mock("@/lib/panel-store.server", () => ({
  kvGet: () => null,
  kvPut: () => true,
  persist: { hydrate: () => {}, saveUserSet: () => {}, readUserSet: () => null },
}));
vi.mock("@/lib/heartbeat/user-sets.server", () => ({
  writeNodeUserSet: () => ({ rev: "r1" }),
  readNodeUserSet: () => null,
}));
vi.mock("@/lib/node-secret-vault.server", () => ({ getNodeBearer: () => "" }));
vi.mock("@/lib/node-policy.server", () => ({ buildNodePolicyServer: async () => ({}) }));
vi.mock("@/lib/panel-security", () => ({ internalAuthToken: () => "tok" }));
vi.mock("@/lib/fleet.server", () => ({
  internalAgentCall: () => ({}),
  readFleetUsage: () => ({}),
  agentFetch: async (_call: unknown, path: string, init?: { body?: string }) => {
    calls.push({ path, body: JSON.parse(init?.body ?? "{}") });
    return { ok: true };
  },
}));

const set = {
  xray: [],
  ssh: [],
  zivpn: [],
  wireguard: [{ username: "w1", publicKey: "k", wgIndex: 2, kind: "wg" }],
  policy: { ports: {} },
};

afterEach(() => {
  calls.length = 0;
  delete process.env.AGENT_URL;
});

describe("mirrorUserSetToAgent", () => {
  it("sends the WireGuard peers with the pushed revision to the panel agent", async () => {
    process.env.AGENT_URL = "http://127.0.0.1:8000";
    const { mirrorUserSetToAgent } = await import("./node-sync.server");
    const ok = await mirrorUserSetToAgent({ id: "sg-sin-01" } as never, set as never, "1731850000000-7");
    expect(ok).toBe(true);
    expect(calls.map((c) => c.path)).toEqual(["/nodes/sg-sin-01/user-set"]);
    expect(calls[0].body.usersRev).toBe("1731850000000-7");
    expect(calls[0].body.wireguard).toHaveLength(1);
  });

  it("does nothing when there is no separate panel agent", async () => {
    const { mirrorUserSetToAgent } = await import("./node-sync.server");
    expect(await mirrorUserSetToAgent({ id: "sg-sin-01" } as never, set as never, "r1")).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
