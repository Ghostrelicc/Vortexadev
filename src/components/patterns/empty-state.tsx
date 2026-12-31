import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  /** Primary action (button / link) rendered under the copy. */
  action?: ReactNode;
  /** Convenience action API (kept so every call site can stay one-liner). */
  actionLabel?: string;
  onAction?: () => void;
  actionHref?: string;
  className?: string;
  /** Compact variant for use inside a table body / inside a card section. */
  inset?: boolean;
}

/**
 * The one empty state for every list, table and panel in the app.
 * Never hand-roll `<div className="py-10 text-center text-xs …">No X.</div>` —
 * an empty region always gets an icon, a specific title and, where one exists,
 * the action that resolves it.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  actionLabel,
  onAction,
  actionHref,
  className,
  inset,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2.5 text-center",
        inset ? "px-4 py-8" : "px-6 py-12",
        className,
      )}
    >
      {Icon && (
        <span className="mb-2 grid size-11 place-items-center rounded-xl bg-primary/10 text-primary">
          <Icon className="h-5 w-5" strokeWidth={1.5} />
        </span>
      )}
      <div className="space-y-1">
        <p className="font-display text-body font-semibold tracking-tight text-foreground">{title}</p>
        {description && (
          <p className="mx-auto max-w-sm text-meta leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
      {action}
      {!action && actionLabel && (onAction || actionHref) && (
        <Button size="sm" onClick={onAction} asChild={!!actionHref}>
          {actionHref ? <a href={actionHref}>{actionLabel}</a> : <span>{actionLabel}</span>}
        </Button>
      )}
    </div>
  );
}
