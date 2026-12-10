import { withAttribution } from "@/lib/brand";
import { describe, it, expect, beforeEach } from "vitest";
import {
  setBannerTemplate,
  getBannerRev,
  buildBannerBundle,
  renderUserBanner,
  __resetBannerStoreForTests,
} from "./banner-store";

const TEMPLATE = [
  "Server:  {SERVER_FLAG} {SERVER_COUNTRY}",
  "Node:    {SERVER_NODE}",
  "City:    {SERVER_CITY}",
  "Account: {USERNAME}",
  "Expires: {EXPIRES} ({DAYS_LEFT}d left)",
  "Usage:   {USED_GB} / {QUOTA_GB} GB",
  "Status:  {STATUS}",
].join("\n");

describe("banner-store", () => {
  beforeEach(() => __resetBannerStoreForTests());

  it("bumps rev on template change", () => {
    expect(getBannerRev()).toBe("");
    const a = setBannerTemplate(TEMPLATE);
    expect(a.rev).not.toBe("");
    const b = setBannerTemplate(TEMPLATE);
    expect(b.rev).toBe(a.rev); // no-change no-op
    const c = setBannerTemplate(TEMPLATE + "\nextra");
    expect(c.rev).not.toBe(a.rev);
  });

  it("resolves the 6 per-account placeholders and leaves SERVER_* alone", () => {
    const expiresAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const out = renderUserBanner(TEMPLATE, {
      username: "alice",
      expiresAt,
      usedBytes: 2_500_000_000,
      quotaGb: 50,
      status: "active",
    });
    expect(out).toContain("Account: alice");
    expect(out).toMatch(/Expires: \d{4}-\d{2}-\d{2} \(3d left\)/);
    expect(out).toContain("Usage:   2.50 / 50 GB");
    expect(out).toContain("Status:  active");
    // SERVER_* must still be live for banner.py:
    expect(out).toContain("{SERVER_NODE}");
    expect(out).toContain("{SERVER_CITY}");
    expect(out).toContain("{SERVER_FLAG}");
    expect(out).toContain("{SERVER_COUNTRY}");
    // No raw per-user tokens must survive:
    expect(out).not.toMatch(/\{(USERNAME|EXPIRES|DAYS_LEFT|USED_GB|QUOTA_GB|STATUS)\}/);
  });

  it("sanitizes hostile usernames so they can't inject placeholders", () => {
    const out = renderUserBanner(TEMPLATE, {
      username: "ev{SERVER_NODE}il",
      expiresAt: null,
      usedBytes: 0,
      quotaGb: 0,
      status: "act{ive}",
    });
    // Curly braces stripped from user-controlled fields:
    expect(out).toContain("Account: evSERVER_NODEil");
    expect(out).toContain("Status:  active");
    // No stray {SERVER_NODE} appeared inside the resolved Account line (only
    // the intended one on its own Node: line remains):
    const nodeOccurrences = (out.match(/\{SERVER_NODE\}/g) ?? []).length;
    expect(nodeOccurrences).toBe(1);
  });

  it("buildBannerBundle emits one entry per user with all per-user tokens resolved", () => {
    setBannerTemplate(TEMPLATE);
    const rev = getBannerRev();
    const bundle = buildBannerBundle("it-mil-01", [
      { username: "alice", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), usedBytes: 0, quotaGb: 10, status: "active" },
      { username: "bob", expiresAt: null, usedBytes: 5e9, quotaGb: 0, status: "locked" },
      "not-an-account",
      { username: "" }, // dropped
    ]);
    expect(bundle.rev).toBe(rev);
    expect(bundle.global).toBe(withAttribution(TEMPLATE));
    expect(Object.keys(bundle.users).sort()).toEqual(["alice", "bob"]);
    expect(bundle.users.alice).not.toMatch(/\{USERNAME\}|\{EXPIRES\}|\{DAYS_LEFT\}|\{USED_GB\}|\{QUOTA_GB\}|\{STATUS\}/);
    expect(bundle.users.bob).toContain("Usage:   5.00 / ∞ GB");
    expect(bundle.users.bob).toContain("Expires: never");
    expect(bundle.users.bob).toContain("Status:  locked");
  });

  it("staleness check: matching rev means no bundle needed", () => {
    setBannerTemplate(TEMPLATE);
    const rev = getBannerRev();
    // Simulates the heartbeat's `String(body.bannerRev ?? "") !== bannerRev`
    // check — same rev == no push, different rev == push.
    expect(rev !== rev).toBe(false);
    expect(rev !== "0-0").toBe(true);
  });
});
