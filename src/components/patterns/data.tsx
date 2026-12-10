import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Aligned key/value primitives — Obsidian.
 *
 * Detail surfaces (account, node, subscription) are rendered as hairline-ruled
 * definition rows, NOT as grids of little boxed mini-cards. Labels are quiet
 * and left; values are right-aligned and, when numeric/identifier, mono. This
 * is the one alignment contract, so every detail panel lines up identically.
 */

/** A stack of definition rows separated by hairlines. Use inside a panel body. */
export function KeyValueList({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn("divide-y divide-border/70", className)}>{children}</dl>;
}

export function KeyValueRow({
  label,
  value,
  mono = true,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  /** Render the value in the tabular mono face (default). Off for prose. */
  mono?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-2.5 first:pt-0 last:pb-0", className)}>
      <dt className="shrink-0 text-[12px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "min-w-0 truncate text-right text-[13px] text-foreground",
          mono && "mono tabular-nums",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

/**
 * A single field rendered as label-over-value — for compact grids where rows
 * would be too wide. Pair inside a responsive grid.
 */
export function Field({
  label,
  value,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <div className="stat-label truncate">{label}</div>
      <div className="mono truncate text-[13px] tabular-nums text-foreground">{value}</div>
    </div>
  );
}

/**
 * A flat list row separated from its siblings by a hairline (via a
 * `divide-y` parent). Replaces per-item bordered mini-cards for lists of
 * sessions, users, nodes, events. Leading slot / body / trailing meta.
 */
export function DataRow({
  leading,
  children,
  trailing,
  onClick,
  className,
}: {
  leading?: ReactNode;
  children: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  className?: string;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      {...(onClick ? { type: "button" as const, onClick } : {})}
      className={cn(
        "flex w-full items-center gap-3 px-1 py-2.5 text-left transition-colors",
        onClick && "cursor-pointer hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        className,
      )}
    >
      {leading && <div className="flex shrink-0 items-center">{leading}</div>}
      <div className="min-w-0 flex-1">{children}</div>
      {trailing && <div className="flex shrink-0 items-center gap-2">{trailing}</div>}
    </Comp>
  );
}

/** The hairline-ruled container for a stack of `DataRow`s. */
export function DataList({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("divide-y divide-border/70", className)}>{children}</div>;
}
