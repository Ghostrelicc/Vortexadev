import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { isPanelUnreachable, looksLikeRestart } from "./use-panel-restart-watcher";
import { shouldRecover } from "@/lib/network-recovery";

const down = { failed: true, neverAnswered: false };
const up = { failed: false, neverAnswered: false };
const loading = { failed: false, neverAnswered: true };

describe("Reconnecting banner", () => {
  it("shows only while both polls fail to reach the server", () => {
    expect(isPanelUnreachable(down, down)).toBe(true);
    expect(isPanelUnreachable(down, loading)).toBe(true);
  });
  it("clears as soon as either poll answers", () => {
    expect(isPanelUnreachable(down, up)).toBe(false);
    expect(isPanelUnreachable(up, down)).toBe(false);
  });
  it("does not show on first load before anything has failed", () => {
    expect(isPanelUnreachable(loading, loading)).toBe(false);
  });
  it("treats network errors, timeouts and 502/503/504 as unreachable, other errors as reachable", () => {
    expect(looksLikeRestart(new ApiError("Network error: Failed to fetch", 0))).toBe(true);
    expect(looksLikeRestart(new ApiError("Request timed out after 20s: /status", 0))).toBe(true);
    expect(looksLikeRestart(new ApiError("Bad gateway", 502))).toBe(true);
    expect(looksLikeRestart(new ApiError("Unavailable", 503))).toBe(true);
    expect(looksLikeRestart(new ApiError("Unauthorized", 401))).toBe(false);
    expect(looksLikeRestart(new ApiError("boom", 500))).toBe(false);
  });
});

describe("network recovery throttle", () => {
  it("resets connections at most every 3 seconds unless forced", () => {
    expect(shouldRecover(10_000, 8_000)).toBe(false);
    expect(shouldRecover(11_000, 8_000)).toBe(true);
    expect(shouldRecover(8_500, 8_000, true)).toBe(true);
  });
});
