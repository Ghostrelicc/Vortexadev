import { describe, expect, it } from "vitest";
import { beatIsFresh, provisionPercent, runningServices, servicesStep, SERVICES_GRACE_MS } from "./provision-services";

const NOW = 10_000_000;

describe("provisioning: services running step", () => {
  it("counts a service as up when only the direct node probe reports it", () => {
    expect(runningServices({}, { xray: true, ssh: false })).toEqual(["xray"]);
  });

  it("counts a service as up from the heartbeat services map", () => {
    expect(runningServices({ ssh: { running: true }, nginx: { running: false } }, null)).toEqual(["ssh"]);
  });

  it("shows 'starting' (not a warning) right after the installer finishes", () => {
    const s = servicesStep({ running: [], installedStack: true, installedAt: NOW - 10_000, now: NOW, probe: { state: "probing", detail: "" } });
    expect(s.state).toBe("active");
  });

  it("warns only after the grace period when the node is unreachable", () => {
    const s = servicesStep({ running: [], installedStack: true, installedAt: NOW - SERVICES_GRACE_MS - 1, now: NOW, probe: { state: "fail", detail: "timeout" } });
    expect(s.state).toBe("warn");
  });

  it("is done as soon as one service runs", () => {
    const s = servicesStep({ running: ["xray"], installedStack: true, installedAt: NOW, now: NOW, probe: { state: "idle", detail: "" } });
    expect(s.state).toBe("done");
  });

  it("is done when the node is online and reports nothing stopped, even with an empty services list", () => {
    const s = servicesStep({ running: [], installedStack: true, installedAt: NOW - 1_000, now: NOW, probe: { state: "probing", detail: "" }, reported: {}, nodeOnline: true });
    expect(s.state).toBe("done");
  });

  it("names the stopped service after the grace period instead of spinning", () => {
    const s = servicesStep({
      running: [],
      installedStack: true,
      installedAt: NOW - SERVICES_GRACE_MS - 1,
      now: NOW,
      probe: { state: "probing", detail: "" },
      reported: { xray: { installed: true, running: false, state: "failed" } },
      nodeOnline: true,
    });
    expect(s.state).toBe("warn");
    expect(s.hint).toContain("xray (failed)");
  });

  it("stops spinning once twice the grace period passed with no report", () => {
    const s = servicesStep({ running: [], installedStack: true, installedAt: NOW - SERVICES_GRACE_MS * 2 - 1, now: NOW, probe: { state: "probing", detail: "" } });
    expect(s.state).toBe("warn");
  });

  it("treats a heartbeat whose timestamp just moved as live despite clock skew", () => {
    // Panel server clock 5 minutes behind this computer.
    expect(beatIsFresh(NOW - 300_000, NOW - 2_000, NOW)).toBe(true);
    expect(beatIsFresh(NOW - 300_000, 0, NOW)).toBe(false);
  });
});

describe("install percentage", () => {
  it("reaches 100% when every required step is done while the optional benchmark is still pending", () => {
    const phases = [
      { state: "done" }, { state: "done" }, { state: "done" }, { state: "done" }, { state: "done" },
      { state: "wait", optional: true },
    ];
    expect(provisionPercent(phases)).toBe(100);
  });

  it("does not reach 100% while a required step is unfinished", () => {
    const phases = [
      { state: "done" }, { state: "done" }, { state: "done" }, { state: "active" },
      { state: "done", optional: true },
    ];
    expect(provisionPercent(phases)).toBe(75);
  });
});
