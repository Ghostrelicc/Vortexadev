import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Card header — Obsidian. A slim label row closed by a hairline. No icon chip:
 * an optional small muted glyph sits inline with the title, meta pinned right.
 *
 *   padding  px-4 py-2.5
 *   divider  border-b border-border
 *   title    font-display text-body-sm font-semibold tracking-tight
 */
export function CardHeaderRow({
  icon: Icon,
  title,
  subtitle,
  meta,
  className,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  /** Small line under the title: counts, scope, protocol list. */
  subtitle?: ReactNode;
  /** Header-right slot: chips, filters, actions. */
  meta?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-b border-border/70 px-4 py-3",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {Icon && (
          <span
            aria-hidden
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-primary/10"
          >
            <Icon className="h-3.5 w-3.5 shrink-0 text-primary" />
          </span>
        )}
        <div className="min-w-0">
          <h3 className="font-display text-body-sm font-semibold leading-snug break-words text-foreground">
            {title}
          </h3>
          {subtitle && <div className="mt-0.5 flex flex-wrap items-center gap-2">{subtitle}</div>}
        </div>
      </div>
      {meta && <div className="flex max-w-full flex-wrap items-center gap-2">{meta}</div>}
    </div>
  );
}

/** Eyebrow/hint text inside a card header subtitle. */
export function CardHeaderHint({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("text-caption font-medium tracking-normal text-muted-foreground", className)}>
      {children}
    </span>
  );
}
