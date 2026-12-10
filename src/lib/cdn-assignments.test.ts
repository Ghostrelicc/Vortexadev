import { describe, expect, it } from "vitest";
import { accountsForCdn } from "./cdn-assignments";

const accounts = [
  { id: "a1", username: "zed", protocol: "vless", cdnIds: ["c1"] },
  { id: "a2", username: "amy", protocol: "ssh", cdnIds: ["c1"] },
  { id: "a3", username: "bob", protocol: "vmess", cdnIds: [] },
  { id: "a4", username: "cat", protocol: "trojan", cdnIds: ["c2"] },
];

describe("accountsForCdn", () => {
  it("lists only accounts that picked this CDN", () => {
    expect(accountsForCdn({ id: "c2" }, accounts).map((a) => a.id)).toEqual(["a4"]);
  });

  it("hides accounts whose protocol group the CDN does not carry", () => {
    expect(accountsForCdn({ id: "c1", protocols: ["xray"] }, accounts).map((a) => a.id)).toEqual(["a1"]);
    expect(accountsForCdn({ id: "c1", protocols: ["ssh"] }, accounts).map((a) => a.id)).toEqual(["a2"]);
  });

  it("respects the CDN's own user allow-list", () => {
    expect(accountsForCdn({ id: "c1", accountIds: ["a2"] }, accounts).map((a) => a.id)).toEqual(["a2"]);
  });
});
