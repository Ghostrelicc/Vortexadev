import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Status chip — the single most repeated element in the panel (every table,
 * every node card, every invoice row). Tinted fill over the card surface,
 * full-strength status text, optional status dot / leading icon, and an
 * optional live pulse for values that are actually changing right now.
 *
 * The API is additive: existing `<Badge variant="success" size="sm">` call
 * sites keep working unchanged.
 */
const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-md border font-medium tracking-normal whitespace-nowrap transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
  {
    variants: {
      variant: {
        default: "border-primary/25 bg-primary/10 text-primary",
        secondary: "border-border bg-muted/60 text-muted-foreground",
        destructive: "border-destructive/25 bg-destructive/10 text-destructive",
        outline: "border-border bg-transparent text-foreground hover:bg-muted/50",
        success: "border-success/25 bg-success/10 text-success",
        warning: "border-warning/25 bg-warning/10 text-warning",
        info: "border-info/25 bg-info/10 text-info",
        neutral: "border-border bg-muted/50 text-muted-foreground",
        solid: "border-transparent bg-primary text-primary-foreground",
      },
      size: {
        xs: "h-4.5 px-1.5 text-micro",
        sm: "h-5 px-1.5 text-micro",
        default: "h-6 px-2 py-0.5 text-caption",
        lg: "h-7 gap-1.5 px-2.5 text-xs",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {
  /** Render a 5px status dot before the label, tinted to the chip color. */
  dot?: boolean;
  /** Pulse the dot — reserve this for genuinely live state. */
  pulse?: boolean;
  /** Add the soft glowing halo used for online presence dots. */
  dotGlow?: boolean;
  /** Optional leading lucide icon. */
  icon?: LucideIcon;
}

function Badge({ className, variant, size, dot, pulse, dotGlow, icon: Icon, children, ...props }: BadgeProps) {
  return (
    <div data-slot="badge" className={cn(badgeVariants({ variant, size }), className)} {...props}>
      {dot && (
        <span
          aria-hidden
          className={cn(
            "h-[5px] w-[5px] shrink-0 rounded-full bg-current",
            dotGlow && "online-dot-glow",
            pulse && "motion-safe:dot-pulse",
          )}
        />
      )}
      {Icon && <Icon aria-hidden className="h-3 w-3 shrink-0" />}
      {children}
    </div>
  );
}

/** Semantic status → chip variant map, so every page spells status the same way. */
export type ChipStatus =
  | "online" | "offline" | "active" | "expired" | "limited" | "disabled"
  | "pending" | "approved" | "rejected" | "warning" | "info" | "unknown";

const STATUS_VARIANT: Record<ChipStatus, NonNullable<BadgeProps["variant"]>> = {
  online: "success",
  active: "success",
  approved: "success",
  offline: "neutral",
  disabled: "neutral",
  unknown: "neutral",
  expired: "destructive",
  rejected: "destructive",
  limited: "warning",
  pending: "warning",
  warning: "warning",
  info: "info",
};

export interface StatusChipProps extends Omit<BadgeProps, "variant"> {
  status: ChipStatus;
  label?: string;
}

function StatusChip({ status, label, dot = true, pulse, children, ...props }: StatusChipProps) {
  return (
    <Badge variant={STATUS_VARIANT[status]} dot={dot} pulse={pulse} dotGlow={status === "online"} {...props}>
      {children ?? label ?? STATUS_LABEL[status] ?? status}
    </Badge>
  );
}

const STATUS_LABEL: Record<ChipStatus, string> = {
  online: "Online",
  offline: "Offline",
  active: "Active",
  expired: "Expired",
  limited: "Limited",
  disabled: "Disabled",
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  warning: "Warning",
  info: "Info",
  unknown: "Unknown",
};

const STATUS_DOT: Record<ChipStatus, string> = {
  online: "bg-success",
  active: "bg-success",
  approved: "bg-success",
  offline: "bg-muted-foreground/60",
  disabled: "bg-muted-foreground/60",
  unknown: "bg-muted-foreground/60",
  expired: "bg-destructive",
  rejected: "bg-destructive",
  limited: "bg-warning",
  pending: "bg-warning",
  warning: "bg-warning",
  info: "bg-info",
};

/** Plain dot + sentence-case status label, for dense tables and dashboard rows. */
function StatusLabel({
  status,
  label,
  pulse,
  className,
}: {
  status: ChipStatus;
  label?: React.ReactNode;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium text-foreground", className)}>
      <span
        aria-hidden
        className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          STATUS_DOT[status],
          status === "online" && "online-dot-glow",
          pulse && "motion-safe:dot-pulse",
        )}
      />
      {label ?? STATUS_LABEL[status]}
    </span>
  );
}

export { Badge, StatusChip, StatusLabel, badgeVariants };
