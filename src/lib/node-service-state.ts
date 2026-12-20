// Browser-safe status logic for the node page's protocol list.
// Reads the live systemd report the node agent sends in its heartbeat.

export type ProtocolState = "unknown" | "running" | "stopped" | "off" | "missing";

export interface LiveServiceReport {
  installed?: boolean;
  running?: boolean;
  /** Unit (and for WireGuard/Telegram, its config) exists — agent >= 2.49.0. */
  present?: boolean;
  /** Turned off from the panel — agent >= 2.49.0. */
  disabled?: boolean;
  binary?: boolean;
  unit?: string;
  state?: string;
  uptime?: number;
}

export function protocolState(live: LiveServiceReport | null | undefined): ProtocolState {
  if (!live) return "unknown";
  if (live.running) return "running";
  if (live.disabled) return "off";
  // Older agents have no `present`: an installed unit counts as present.
  const present = live.present ?? Boolean(live.installed);
  return present ? "stopped" : "missing";
}

/** Whether the protocol is on the server at all (installed, maybe switched off). */
export function protocolPresent(state: ProtocolState): boolean {
  return state === "running" || state === "stopped" || state === "off";
}

export const PROTOCOL_STATE_LABEL: Record<ProtocolState, string> = {
  unknown: "no report",
  running: "running",
  stopped: "stopped",
  off: "turned off",
  missing: "not installed",
};

export type AddonProtocol = "wireguard" | "amneziawg" | "mtproto";
export type ManagedService = "ssh" | "xray" | "zivpn" | "wireguard" | "amneziawg" | "mtproto";
export type ServiceAction = "install" | "reinstall" | "uninstall" | "enable" | "disable" | "restart" | "upgrade";

/** Install-time env flags for the optional protocols. Empty when the row
 *  predates the choice, so the installer keeps asking on the terminal. */
export function addonInstallEnv(addons: readonly AddonProtocol[] | undefined): string {
  if (!addons) return "";
  const on = (p: AddonProtocol) => (addons.includes(p) ? "1" : "0");
  return ` INSTALL_WIREGUARD=${on("wireguard")} INSTALL_AMNEZIAWG=${on("amneziawg")} INSTALL_MTPROTO=${on("mtproto")}`;
}

/** SSH is how the operator logs in, so it is only ever repaired/restarted. */
export function serviceActionAllowed(service: ManagedService, action: ServiceAction): boolean {
  if (action === "upgrade") return service === "wireguard" || service === "amneziawg" || service === "mtproto";
  if (service === "ssh") return action === "install" || action === "reinstall" || action === "restart";
  return true;
}
