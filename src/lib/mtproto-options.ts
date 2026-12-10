// Browser-safe rules for the Telegram MTProto proxy. They mirror
// backend/agent/mtproto_conf.py so the forms reject what the panel would.
import type { MtprotoSettings } from "@/lib/api";

/** TCP ports the server already uses (SSH, web, TLS tunnels, Cloudflare, agent). */
export const MTP_RESERVED_TCP = [
  22, 80, 443, 445, 447, 777, 4001, 4002, 8080, 8443, 8880,
  2052, 2053, 2082, 2083, 2086, 2087, 2095, 2096, 9785,
];

export const MTP_DEFAULTS: MtprotoSettings = {
  port: 9443,
  tlsDomain: "www.google.com",
  adTag: "",
  tls: true,
  secure: false,
  connsPerDevice: 8,
  nodes: {},
};

const HEX32 = /^[0-9a-f]{32}$/;
const DOMAIN = /^(?=.{3,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

export function mtpPortError(port: unknown, name = "Port"): string {
  const n = Number(port);
  if (!Number.isInteger(n)) return `${name} must be a number`;
  if (n < 1 || n > 65535) return `${name} must be between 1 and 65535`;
  if (MTP_RESERVED_TCP.includes(n)) return `${name} ${n} is already used by the server; pick another`;
  return "";
}

export function mtpAdTagError(tag: string): string {
  const t = tag.trim().toLowerCase();
  if (!t) return "";
  return HEX32.test(t) ? "" : "Ad tag must be the 32 hex characters @MTProxybot gives you";
}

export function mtpDomainError(domain: string): string {
  return DOMAIN.test(domain.trim().toLowerCase())
    ? ""
    : "Fake-TLS domain must be a real website name, for example www.google.com";
}

/** First problem with the settings form, or "" when it can be saved. */
export function mtpSettingsError(s: MtprotoSettings): string {
  const base =
    mtpPortError(s.port) || mtpDomainError(s.tlsDomain) || mtpAdTagError(s.adTag ?? "");
  if (base) return base;
  if (!s.tls && !s.secure) return "Turn on at least one link type (Fake-TLS or Secure)";
  const cpd = Number(s.connsPerDevice);
  if (!Number.isInteger(cpd) || cpd < 1 || cpd > 64) return "Connections per device must be 1-64";
  for (const [nodeId, row] of Object.entries(s.nodes ?? {})) {
    if (row.port !== undefined && row.port !== null && String(row.port) !== "") {
      const e = mtpPortError(row.port, `Port for ${nodeId}`);
      if (e) return e;
    }
    const e = mtpAdTagError(row.adTag ?? "");
    if (e) return e;
  }
  return "";
}

/** A fresh 32-hex client secret. */
export function newMtpSecret(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
