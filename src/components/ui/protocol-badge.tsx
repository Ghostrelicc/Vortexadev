import type * as React from "react";

import { cn } from "@/lib/utils";
import { PROTOCOL_LABELS, type Protocol } from "@/lib/api";

/**
 * Protocol tag — one refined chip language for VLESS, VMess, Trojan, SSH and
 * the rest. Tone comes from the `--proto-*` token triplets (bg / fg / line) so
 * dark and indigo-light stay paired; the colour rules live in `styles.css`
 * under `[data-slot="protocol-badge"]` so every call site renders the same
 * tinted matte capsule with a tone dot.
 */
export type ProtocolKey = Protocol | "unknown";

/** Canonical tag labels — short, uniformly cased protocol names. Rendered
 *  uppercase by the chip itself; tooltip carries the spelled-out name. */
export const PROTOCOL_TAGS: Record<Protocol, string> = {
  ssh: "SSH",
  vmess: "VMess",
  vless: "VLESS",
  trojan: "Trojan",
  zivpn: "ZiVPN",
  wireguard: "WireGuard",
  amneziawg: "AmneziaWG",
  mtproto: "MTProto",
};

/** Spelled-out names for tooltips (SSH / WS, ZIVPN UDP, Telegram Proxy, …). */
const PROTOCOL_TITLES: Record<ProtocolKey, string> = {
  ...PROTOCOL_LABELS,
  unknown: "Unknown protocol",
};

const PROTOCOL_SIZE = {
  xs: "h-5 gap-1 px-1.5 text-[10px]",
  sm: "h-[22px] gap-1.5 px-2 text-[10.5px]",
  md: "h-[26px] gap-1.5 px-2.5 text-[11.5px]",
} as const;

export function protocolKey(raw: string): ProtocolKey {
  const key = raw.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PROTOCOL_TAGS, key)) return key as Protocol;
  if (key === "telegram proxy" || key === "tg proxy") return "mtproto";
  if (key === "ssh / ws" || key === "ssh-ws") return "ssh";
  if (key === "zivpn udp" || key === "zivpn") return "zivpn";
  if (key === "amnezia wg" || key === "amneziawg") return "amneziawg";
  if (key === "wire guard" || key === "wg") return "wireguard";
  if (key === "awg") return "amneziawg";
  if (key === "mt" || key === "mtproto") return "mtproto";
  return "unknown";
}

/** Tone colour for legends / bars / dots. */
export function protocolColor(protocol?: string | null): string {
  return `var(--proto-${protocolKey(String(protocol ?? ""))}-fg)`;
}

export function ProtocolBadge({
  protocol,
  label,
  size = "sm",
  className,
  dot = true,
  ...props
}: {
  protocol?: string | null;
  label?: React.ReactNode;
  size?: keyof typeof PROTOCOL_SIZE;
  /** Leading tone dot — kept by default so tags scan by colour. */
  dot?: boolean;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLSpanElement>, "children">) {
  const raw = String(protocol ?? "").trim();
  const key = protocolKey(raw);
  const text =
    label ??
    (key === "unknown" ? (raw ? raw.toUpperCase() : "—") : PROTOCOL_TAGS[key]);
  const title = key === "unknown" ? String(text) : PROTOCOL_TITLES[key];
  return (
    <span
      data-slot="protocol-badge"
      data-protocol={key}
      data-size={size}
      title={typeof props.title === "string" ? props.title : title}
      className={cn(
        "mono inline-flex max-w-full shrink-0 items-center rounded-md border font-semibold uppercase leading-none tracking-[0.06em] whitespace-nowrap transition-colors duration-200",
        PROTOCOL_SIZE[size],
        className,
      )}
      {...props}
    >
      {dot && <span aria-hidden data-slot="protocol-badge-dot" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />}
      {text}
    </span>
  );
}
