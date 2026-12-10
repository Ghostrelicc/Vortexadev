import * as React from "react";
import { AlertTriangle, Info, XOctagon, X } from "lucide-react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export type AlertSeverity = "critical" | "warning" | "info";

const SEVERITY_META: Record<
  AlertSeverity,
  { icon: React.ComponentType<{ className?: string }>; border: string; bg: string; text: string; iconTone: string }
> = {
  critical: {
    icon: XOctagon,
    border: "border-destructive/30",
    bg: "bg-destructive/10",
    text: "text-foreground",
    iconTone: "text-destructive",
  },
  warning: {
    icon: AlertTriangle,
    border: "border-warning/30",
    bg: "bg-warning/10",
    text: "text-foreground",
    iconTone: "text-warning",
  },
  info: {
    icon: Info,
    border: "border-primary/20",
    bg: "bg-primary/10",
    text: "text-foreground",
    iconTone: "text-primary",
  },
};

export function AlertBanner({
  severity,
  title,
  description,
  action,
  onDismiss,
  dense = false,
  className,
}: {
  severity: AlertSeverity;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  onDismiss?: () => void;
  dense?: boolean;
  className?: string;
}) {
  const meta = SEVERITY_META[severity];
  const Icon = meta.icon;

  if (dense) {
    return (
      <div
        role={severity === "critical" ? "alert" : "status"}
        className={cn(
          "flex items-center gap-3 rounded-md border px-3 py-2 text-xs transition-colors",
          meta.border,
          meta.bg,
          className,
        )}
      >
        <Icon className={cn("h-3.5 w-3.5 shrink-0", meta.iconTone)} />
        <div className="min-w-0 flex-1">
          <span className="font-semibold tracking-tight text-foreground">{title}</span>
          {description && (
            <span className="ml-2 text-muted-foreground/80">{description}</span>
          )}
        </div>
        {action}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="ml-1 rounded-md p-1 text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground transition-colors"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    );
  }

  return (
    <Card
      role={severity === "critical" ? "alert" : "status"}
      className={cn(
        "border overflow-hidden",
        meta.border,
        meta.bg,
        className,
      )}
    >
      <div className="flex items-start gap-4 p-4">
        <div className={cn("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-background/50 border", meta.border)}>
          <Icon className={cn("h-4 w-4", meta.iconTone)} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold tracking-tight text-foreground">{title}</div>
          {description && (
            <div className="mt-1 text-xs text-muted-foreground/80 leading-relaxed">
              {description}
            </div>
          )}
          {action && <div className="mt-3">{action}</div>}
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="shrink-0 rounded-md p-1.5 text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </Card>
  );
}
