import { Link } from "@tanstack/react-router";
import { ChevronLeft, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";


export const GRID_4 = "grid gap-3 sm:grid-cols-2 xl:grid-cols-4";
export const GRID_5 = "grid gap-3 grid-cols-2 sm:grid-cols-3 xl:grid-cols-5";
export const GRID_3 = "grid gap-3 md:grid-cols-2 xl:grid-cols-3";
export const GRID_6 = "grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6";

export function PageBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("page-body space-y-6", className)}>{children}</div>;
}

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
          <h1 className="break-words font-display text-[1.65rem] leading-tight tracking-[-0.035em] text-foreground sm:text-[1.9rem] font-semibold">
            {title}
          </h1>
        </div>
        {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className="page-masthead-rule" />
    </header>
  );
}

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

export function SectionRule({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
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
