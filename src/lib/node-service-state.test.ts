import { describe, expect, it } from "vitest";
import {
  protocolState, protocolPresent, addonInstallEnv, serviceActionAllowed,
} from "./node-service-state";

describe("protocolState", () => {
  it("shows a protocol the admin turned off as off, not missing", () => {
    expect(protocolState({ installed: false, running: false, present: true, disabled: true })).toBe("off");
    expect(protocolPresent("off")).toBe(true);
  });
  it("shows a never-installed protocol as not installed", () => {
    expect(protocolState({ installed: false, running: false, present: false })).toBe("missing");
  });
  it("falls back to installed for agents without the present flag", () => {
    expect(protocolState({ installed: true, running: false })).toBe("stopped");
  });
  it("is unknown without a report", () => {
    expect(protocolState(null)).toBe("unknown");
  });
});

describe("install command flags", () => {
  it("passes each picked optional protocol as 1 and the rest as 0", () => {
    expect(addonInstallEnv(["wireguard", "mtproto"])).toBe(
      " INSTALL_WIREGUARD=1 INSTALL_AMNEZIAWG=0 INSTALL_MTPROTO=1",
    );
  });
  it("leaves the choice to the installer for servers added before the option existed", () => {
    expect(addonInstallEnv(undefined)).toBe("");
  });
});

describe("serviceActionAllowed", () => {
  it("never lets SSH be turned off or removed", () => {
    expect(serviceActionAllowed("ssh", "uninstall")).toBe(false);
    expect(serviceActionAllowed("ssh", "disable")).toBe(false);
    expect(serviceActionAllowed("ssh", "reinstall")).toBe(true);
    expect(serviceActionAllowed("wireguard", "uninstall")).toBe(true);
  });
});
