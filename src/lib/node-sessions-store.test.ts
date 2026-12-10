import { describe, expect, it } from "vitest";
import { fleetSessionsFor, matchAccount } from "./node-sessions-store";
import type { Account } from "./api";

const account = { id: "account-ssh", username: "alice", protocol: "ssh" } as Account;
describe("UUID-keyed node devices", () => {
  it("resolves account ids to display names and the correct service", () => {
    expect(matchAccount([account], account.id)).toBe(account);
    const rows = fleetSessionsFor("node-1", { [account.id]: {
      ips: ["203.0.113.10", "203.0.113.11"], byNode: { "node-1": 2 },
      devices: ["203.0.113.10", "203.0.113.11"].map((ip) => ({ ip, nodes: ["node-1"], at: Date.now(), svc: ["ssh"] })),
    } }, [account]);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.user === "alice" && row.accountId === account.id && row.service === "ssh")).toBe(true);
  });
});