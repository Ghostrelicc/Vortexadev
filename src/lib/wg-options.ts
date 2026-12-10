// Browser-safe rules for WireGuard / AmneziaWG options. They mirror
// backend/agent/wireguard_conf.py so the forms reject what the panel would.
import type { WgClientOptions, WireguardSettings } from "@/lib/api";

export const WG_MTU_MIN = 1280;
export const WG_MTU_MAX = 1500;
/** UDP ports WireGuard may never take: DNS and the ZIVPN listener. */
export const WG_RESERVED_UDP = [53, 5667];

export const WG_DEFAULTS: WireguardSettings = {
  wgPort: 51820,
  awgPort: 51821,
  serverMtu: 1420,
  clientMtu: 1420,
  dns1: "1.1.1.1",
  dns2: "1.0.0.1",
  keepalive: 25,
  allowedIps: "0.0.0.0/0, ::/0",
};

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;

function isIp(v: string) {
  return IPV4.test(v) || (v.includes(":") && IPV6.test(v));
}

function isCidr(v: string) {
  const [ip, bits, extra] = v.split("/");
  if (extra !== undefined || !ip || !isIp(ip)) return false;
  if (bits === undefined) return true;
  const n = Number(bits);
  return Number.isInteger(n) && n >= 0 && n <= (ip.includes(":") ? 128 : 32);
}

function inRange(v: number | undefined | null, lo: number, hi: number) {
  return v === undefined || v === null || (Number.isInteger(v) && v >= lo && v <= hi);
}

/** First problem with a set of client options, or "" when they are fine. */
export function wgOptionsError(o: WgClientOptions): string {
  if (!inRange(o.clientMtu, WG_MTU_MIN, WG_MTU_MAX)) return `MTU must be between ${WG_MTU_MIN} and ${WG_MTU_MAX}`;
  if (!inRange(o.keepalive, 0, 600)) return "Keepalive must be between 0 and 600 seconds";
  for (const [k, v] of [["DNS 1", o.dns1], ["DNS 2", o.dns2]] as const) {
    if (v && !isIp(v.trim())) return `${k} must be an IP address`;
  }
  if (o.allowedIps !== undefined && o.allowedIps.trim()) {
    const bad = o.allowedIps.split(",").map((x) => x.trim()).filter(Boolean).find((x) => !isCidr(x));
    if (bad) return `"${bad}" is not a valid address range`;
  }
  if (!inRange(o.jc, 1, 128)) return "Jc must be between 1 and 128";
  if (!inRange(o.jmin, 0, 1280)) return "Jmin must be between 0 and 1280";
  if (!inRange(o.jmax, 1, 1280)) return "Jmax must be between 1 and 1280";
  if (o.jmin != null && o.jmax != null && o.jmin >= o.jmax) return "Jmin must be smaller than Jmax";
  return "";
}

/** First problem with the panel-wide settings, or "". */
export function wgSettingsError(s: Partial<WireguardSettings>): string {
  for (const [name, port] of [["WireGuard", s.wgPort], ["AmneziaWG", s.awgPort]] as const) {
    if (port === undefined) continue;
    if (!inRange(port, 1, 65535)) return `${name} port must be between 1 and 65535`;
    if (WG_RESERVED_UDP.includes(port)) return `UDP port ${port} is used by another service`;
  }
  if (s.wgPort !== undefined && s.wgPort === s.awgPort) return "WireGuard and AmneziaWG need different ports";
  if (!inRange(s.serverMtu, WG_MTU_MIN, WG_MTU_MAX)) return `Server MTU must be between ${WG_MTU_MIN} and ${WG_MTU_MAX}`;
  const obf = [s.awgS1, s.awgS2, s.awgH1, s.awgH2, s.awgH3, s.awgH4];
  const filled = obf.filter((v) => v !== undefined && v !== null);
  if (filled.length && filled.length !== obf.length) return "Fill in all of S1, S2, H1-H4 or leave them all empty";
  if (filled.length) {
    if (!inRange(s.awgS1, 0, 1132) || !inRange(s.awgS2, 0, 1188)) return "S1 must be 0-1132 and S2 0-1188";
    if ((s.awgS1 as number) + 56 === s.awgS2) return "S1 + 56 must not equal S2";
    const hs = [s.awgH1, s.awgH2, s.awgH3, s.awgH4] as number[];
    if (hs.some((h) => !inRange(h, 5, 4294967295))) return "H1-H4 must be between 5 and 4294967295";
    if (new Set(hs).size !== 4) return "H1-H4 must all be different";
  }
  return wgOptionsError(s);
}

/** Drop blank keys so the account inherits the panel default for them. */
export function compactWgOptions(o: WgClientOptions): WgClientOptions {
  const out: WgClientOptions = {};
  for (const [k, v] of Object.entries(o) as [keyof WgClientOptions, unknown][]) {
    if (v === undefined || v === null || (typeof v === "string" && !v.trim())) continue;
    if (typeof v === "number" && !Number.isFinite(v)) continue;
    (out as Record<string, unknown>)[k] = typeof v === "string" ? v.trim() : v;
  }
  return out;
}
