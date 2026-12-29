import type * as React from "react";

import { cn } from "@/lib/utils";
import { PROTOCOL_LABELS, type Protocol } from "@/lib/api";

const PROTOCOL_CLASS: Record<Protocol | "unknown", string> = {
  vless: "bg-[var(--proto-vless-bg)] text-[var(--proto-vless-fg)]",
  vmess: "bg-[var(--proto-vmess-bg)] text-[var(--proto-vmess-fg)]",
  trojan: "bg-[var(--proto-trojan-bg)] text-[var(--proto-trojan-fg)]",
  ssh: "bg-[var(--proto-ssh-bg)] text-[var(--proto-ssh-fg)]",
  zivpn: "bg-[var(--proto-zivpn-bg)] text-[var(--proto-zivpn-fg)]",
  wireguard: "bg-[var(--proto-wireguard-bg)] text-[var(--proto-wireguard-fg)]",
  amneziawg: "bg-[var(--proto-amneziawg-bg)] text-[var(--proto-amneziawg-fg)]",
  mtproto: "bg-[var(--proto-mtproto-bg)] text-[var(--proto-mtproto-fg)]",
  unknown: "bg-[var(--proto-unknown-bg)] text-[var(--proto-unknown-fg)]",
};

const PROTOCOL_SIZE = {
  xs: "h-4.5 px-1.5 text-micro",
  sm: "h-5 px-1.5 text-micro",
  md: "h-6 px-2 text-caption",
} as const;

function protocolKey(raw: string): Protocol | "unknown" {
  const key = raw.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PROTOCOL_LABELS, key)) return key as Protocol;
  if (key === "telegram proxy" || key === "tg proxy") return "mtproto";
  if (key === "ssh / ws") return "ssh";
  if (key === "zivpn udp" || key === "zivpn") return "zivpn";
  if (key === "amnezia wg" || key === "amneziawg") return "amneziawg";
  if (key === "wire guard") return "wireguard";
  return "unknown";
}

export function protocolColor(protocol?: string | null): string {
  const key = protocolKey(String(protocol ?? ""));
  return `var(--proto-${key}-bg)`;
}

export function ProtocolBadge({
  protocol,
  label,
  size = "sm",
  className,
  ...props
}: {
  protocol?: string | null;
  label?: React.ReactNode;
  size?: keyof typeof PROTOCOL_SIZE;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLSpanElement>, "children">) {
  const raw = String(protocol ?? "").trim();
  const key = protocolKey(raw);
  const text =
    label ?? (key === "unknown" ? (raw ? raw.toUpperCase() : "—") : PROTOCOL_LABELS[key]);
  return (
    <span
      data-slot="protocol-badge"
      data-protocol={key}
      className={cn(
        "mono inline-flex max-w-full shrink-0 items-center rounded-md border-0 font-semibold leading-none tracking-normal whitespace-nowrap transition-colors duration-150",
        PROTOCOL_SIZE[size],
        PROTOCOL_CLASS[key],
        className,
      )}
      {...props}
    >
      {text}
    </span>
  );
}
