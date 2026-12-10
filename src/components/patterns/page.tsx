import { Link } from "@tanstack/react-router";
import { ChevronLeft, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Page-level layout primitives — Vortexa "Obsidian".
 *
 * Structure is carried by SPACE and HAIRLINES, not by boxes. A page opens with
 * a typographic masthead (eyebrow + title, closed by a full-width rule), then
 * bands of content separated by labelled `SectionRule`s. The max-width and
 * horizontal gutters live in `app-shell.tsx` <main>.
 *
 * Type scale:
 *   1. page title (h1):   font-display text-[1.6rem] font-semibold tracking-tight
 *   2. section title (h2):font-display text-[15px] font-semibold tracking-tight
 *   3. card title (h3):   font-display text-[13px] font-semibold (CardHeaderRow)
 *   4. body:              text-[13px] leading-relaxed
 *   5. eyebrow / label:   stat-label (11px uppercase micro-caps)
 *   6. numeric:           mono tabular-nums (StatValue)
 */

/**
 * Metric grids — responsive grids of individually-boxed, compact `StatCard`
 * cells with a clear, consistent gap between them (no hairline "one connected
 * panel" frame). Each cell owns its border, tint and hover; the grid only sets
 * the columns and the gap, and cells wrap to a new row when they don't fit.
 */
export const GRID_4 = "grid gap-3 sm:grid-cols-2 xl:grid-cols-4";
export const GRID_5 = "grid gap-3 grid-cols-2 sm:grid-cols-3 xl:grid-cols-5";
export const GRID_3 = "grid gap-3 md:grid-cols-2 xl:grid-cols-3";
export const GRID_6 = "grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6";

/** Vertical rhythm wrapper for a whole route. */
export function PageBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("page-body space-y-8 animate-in fade-in-0 duration-200", className)}>{children}</div>;
}

/**
 * Page masthead: eyebrow + title (+ description) on the left, actions right,
 * closed by a full-width hairline. No icon chip — hierarchy comes from type.
 * `icon` is accepted for source-compat but intentionally not rendered.
 */
export function PageHeader({
  eyebrow,
  title,
  actions,
  className,
}: {
  icon?: LucideIcon;
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("page-masthead space-y-4", className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-full space-y-2">
          {eyebrow && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 stat-label text-[10px] tracking-[0.14em]">{eyebrow}</div>
          )}
          <h1 className="break-words font-display text-[1.8rem] leading-[1.1] tracking-[-0.02em] text-foreground sm:text-[2.05rem] font-semibold">
            {title}
          </h1>
        </div>
        {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className="page-masthead-rule" />
    </header>
  );
}

/**
 * Detail route breadcrumb eyebrow.
 */
export function PageBreadcrumb({
  parentLabel,
  parentTo,
  current,
  className,
}: {
  parentLabel: string;
  parentTo: string;
  current?: ReactNode;
  className?: string;
}) {
  return (
    <nav
      aria-label="Breadcrumb"
      className={cn(
        "flex min-w-0 items-center gap-1.5 stat-label",
        className,
      )}
    >
      <Link to={parentTo} className="flex items-center gap-1 transition-colors hover:text-foreground">
        <ChevronLeft className="h-3 w-3" />
        {parentLabel}
      </Link>
      {current && (
        <>
          <span aria-hidden className="text-border">/</span>
          <span className="truncate normal-case tracking-normal text-foreground/80">{current}</span>
        </>
      )}
    </nav>
  );
}

/**
 * A labelled hairline that opens a band of content — the primary way to
 * separate regions on a page WITHOUT wrapping each in its own card.
 *
 *   OVERVIEW ─────────────────────────────  [right meta]
 */
export function SectionRule({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  /** Quiet trailing note appended after the label, before the rule. */
  hint?: ReactNode;
  /** Right-aligned meta / controls. */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-3", className)}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-2">
        <span className="section-rule-label">{label}</span>
        {hint && <span className="text-[11px] text-muted-foreground/70">{hint}</span>}
      </div>
      <span aria-hidden className="section-rule-line" />
      {children && <div className="flex max-w-full flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** A titled band of content inside a page. */
export function PageSection({
  title,
  hint,
  actions,
  children,
  className,
}: {
  title?: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("page-section space-y-4", className)}>
      {(title || actions) && (
        <div className="page-section-head flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            {title && (
              <h2 className="section-heading font-display text-[16px] font-semibold leading-tight tracking-tight text-foreground">
                {title}
              </h2>
            )}
            {hint && <p className="mt-0.5 text-[12px] text-muted-foreground">{hint}</p>}
          </div>
          {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
