import type { LucideIcon } from "lucide-react";
import { ArrowUpRight } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Eyebrow label above a metric. One implementation, used everywhere. */
export function StatLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("stat-label", className)}>{children}</div>;
}

/** The big tabular number inside a metric cell. */
export function StatValue({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("mono text-[1.25rem] font-semibold leading-none tracking-tight tabular-nums text-foreground", className)}>
      {children}
    </div>
  );
}

type Tone = "primary" | "success" | "warning" | "destructive" | "info";

/** Tone → tinted-tile modifier class (drives border + hover wash via CSS var). */
const TILE_TONE: Record<Tone, string> = {
  primary: "tone-primary",
  success: "tone-success",
  warning: "tone-warning",
  destructive: "tone-destructive",
  info: "tone-info",
};

/** Tone → text colour for icons / the hover arrow / accents. */
const TEXT_TONE: Record<Tone, string> = {
  primary: "text-primary",
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
  info: "text-info",
};

/**
 * A responsive grid of individually-boxed metric cells with a clear, even gap
 * between them — NOT a hairline-joined panel. Children are boxed `StatCard`
 * cells; each owns its border/tint/hover, the band only sets columns + gap.
 * Pass `cols` to override the responsive column count.
 *
 *   <MetricBand cols="sm:grid-cols-2 lg:grid-cols-4"><StatCard …/>…</MetricBand>
 */
export function MetricBand({
  children,
  cols,
  className,
}: {
  children: ReactNode;
  cols?: string;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-3", cols ?? "sm:grid-cols-2 lg:grid-cols-4", className)}>
      {children}
    </div>
  );
}

export interface StatCardProps {
  label: ReactNode;
  value: ReactNode;
  icon?: LucideIcon;
  /** Short trailing note: delta, unit, or context line. */
  hint?: ReactNode;
  /** Directional colouring for the hint. */
  trend?: "up" | "down" | "flat";
  /** Chip or action rendered in the top-right corner. */
  action?: ReactNode;
  /** Status / context accent — tints the border, icon and hover wash so the
   *  card's colour encodes what it is. Omit for a neutral cell. */
  tone?: Tone;
  /** Categorical accent (usually a chart-ramp token like `"var(--color-chart-3)"`)
   *  for sibling cards that carry no status but must still be told apart. A
   *  semantic `tone` always wins over this. */
  accentVar?: string;
  className?: string;
  onClick?: () => void;
}

/**
 * Compact metric card — the panel's reference stat tile. A self-contained,
 * individually-boxed card (hairline border, faint tint, refined hover), sized
 * to its content: small icon + eyebrow label on one line, a dominant mono value,
 * and an optional supporting line. Drop several into a `GRID_*` / `MetricBand`
 * grid and they line up with a clear gap between them.
 */
export function StatCard({ label, value, icon: Icon, hint, trend = "flat", action, tone, accentVar, className, onClick }: StatCardProps) {
  const Comp = onClick ? "button" : "div";
  const categorical = !tone && !!accentVar;
  // Neutral cards still carry the primary tile identity (like the dashboard's
  // lead tile) so no card in the panel reads flat/grey.
  const effectiveTone = tone ?? (categorical ? undefined : "primary");
  const toneStyle = categorical ? ({ "--tile-tone": accentVar } as CSSProperties) : undefined;
  const toneClass = effectiveTone ? TILE_TONE[effectiveTone] : undefined;

  return (
    <Comp
      {...(onClick ? { type: "button" as const, onClick } : {})}
      style={toneStyle}
      className={cn(
        "group relative flex min-w-0 w-full items-start gap-2.5 p-4 text-left stat-tile",
        toneClass,
        onClick &&
          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        className,
      )}
    >
      {Icon && (
        <span
          aria-hidden
          className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md bg-[color-mix(in_oklab,var(--tile-tone)_11%,transparent)]"
        >
          <Icon className="h-3.5 w-3.5 text-[color:var(--tile-tone)]" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span aria-hidden className="h-1 w-1 shrink-0 rounded-full bg-[color:var(--tile-tone)]" />
          <StatLabel className="min-w-0 truncate">{label}</StatLabel>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {action}
            {onClick && !action && (
              <ArrowUpRight
                className="h-3 w-3 text-[color:var(--tile-tone)] opacity-0 transition-opacity duration-150 group-hover:opacity-100"
              />
            )}
          </div>
        </div>

        <div className="mt-1 min-w-0 truncate font-mono text-[1.25rem] font-semibold leading-none tracking-tight tabular-nums text-foreground">
          {value}
        </div>
        {hint && (
          <div
            className={cn(
              "mt-1 text-caption leading-snug break-words",
              trend === "up" && "text-success",
              trend === "down" && "text-destructive",
              trend === "flat" && "text-muted-foreground",
            )}
          >
            {hint}
          </div>
        )}
      </div>
    </Comp>
  );
}

/**
 * Extra-compact metric — smaller number, tighter box — for dense secondary
 * strips. Same self-contained boxed treatment as `StatCard`.
 */
export function StatCell({
  label,
  value,
  hint,
  tone,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: Tone;
  className?: string;
}) {
  return (
    <div className={cn("stat-tile flex flex-col gap-1 p-3.5", TILE_TONE[tone ?? "primary"], className)}>
      <div className="flex items-center gap-1.5">
        <span aria-hidden className="h-1 w-1 shrink-0 rounded-full bg-[color:var(--tile-tone)]" />
        <StatLabel className="truncate">{label}</StatLabel>
      </div>
      <div className="mono text-[1.1rem] font-semibold leading-none tracking-tight tabular-nums text-foreground">{value}</div>
      {hint && <div className="text-caption leading-snug text-muted-foreground">{hint}</div>}
    </div>
  );
}

const METER_TONE = {
  primary: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  info: "bg-info",
} as const;

export interface MetricCardProps {
  label: ReactNode;
  value: ReactNode;
  icon?: LucideIcon;
  /** Secondary line under the value — a delta or a unit of context. */
  hint?: ReactNode;
  /** Directional colouring for the hint. */
  trend?: "up" | "down" | "flat";
  /** A pulsing accent dot by the label. Use ONLY for true real-time metrics so
   *  a historical number is never dressed up as live. */
  live?: boolean;
  /** The one hero metric in a band — lights the icon badge in cyan (tone=primary). */
  accent?: boolean;
  /** Categorical accent for sibling cards that live in the same section but must
   *  still be told apart at a glance (e.g. per-protocol tiles). Pass a CSS colour,
   *  usually a chart-ramp token like `"var(--color-chart-3)"`. A semantic `tone`
   *  (or `accent`) always wins over this. Drives the tint, icon badge, hover glow
   *  and meter together via `--tile-tone`, so the whole card stays cohesive. */
  accentVar?: string;
  /** Status / context colour. Drives the icon badge, the tile tint and the
   *  hover glow, so a card's colour encodes what it is. Omit for a neutral card
   *  that only warms to cyan on hover. */
  tone?: Tone;
  /** Larger, gradient-washed hero treatment for the one lead card in a region. */
  featured?: boolean;
  /** Hairline saturation meter at the base, for CPU / memory / disk. */
  meter?: { value: number; tone?: keyof typeof METER_TONE };
  size?: "default" | "compact";
  className?: string;
  onClick?: () => void;
}

/**
 * Premium metric card — the primary dashboard surface. A richer, individually-
 * boxed card than `StatCard`: eyebrow + coloured icon badge on top, a dominant
 * mono value, a trend line, and an optional saturation meter.
 *
 * Colour is meaningful: pass `tone` (success / warning / destructive / info) to
 * make the badge, tint and hover glow carry status; pass `accent` for the cyan
 * hero; pass `accentVar` for a cohesive categorical accent on sibling cards; pass
 * none for a quiet neutral card that only warms on hover. Set `featured` for the
 * single lead card in a region (larger, gradient-washed).
 *
 * Height is content-driven and compact: the card has no fixed floor, so a dense
 * card grows and a sparse one stays short. Inside a grid/flex row, siblings still
 * equalise to the tallest in that row — so a strip reads as one aligned band
 * while a different section sizes to its own content.
 */
export function MetricCard({
  label,
  value,
  icon: Icon,
  hint,
  trend = "flat",
  live = false,
  accent = false,
  accentVar,
  tone,
  featured = false,
  meter,
  size = "default",
  className,
  onClick,
}: MetricCardProps) {
  const compact = size === "compact";
  const Comp = onClick ? "button" : "div";
  // The effective tone: explicit `tone` wins; `accent` implies primary; a
  // neutral card still takes the primary tile identity so the strip stays
  // cohesive with the dashboard status tiles.
  const activeTone: Tone | undefined = tone ?? (accent ? "primary" : undefined);
  // A categorical accent only applies when no semantic tone claimed the card.
  const categorical = !activeTone && !!accentVar;
  const toneStyle = categorical ? ({ "--tile-tone": accentVar } as CSSProperties) : undefined;
  const toneClass = categorical ? undefined : TILE_TONE[activeTone ?? "primary"];

  return (
    <Comp
      {...(onClick ? { type: "button" as const, onClick } : {})}
      style={toneStyle}
      className={cn(
        "group relative flex min-w-0 w-full flex-col text-left",
        featured
          ? "card-raised p-4"
          : activeTone || categorical
            ? cn("stat-tile-tinted", toneClass)
            : "stat-tile tone-primary",
        compact && "p-3",
        onClick &&
          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        className,
      )}
    >
      <div className="flex items-center gap-1.5">
        {Icon && (
          <span
            aria-hidden
            className={cn(
              "grid shrink-0 place-items-center rounded-md bg-[color-mix(in_oklab,var(--tile-tone)_11%,transparent)]",
              featured ? "h-7 w-7" : compact ? "h-6 w-6" : "h-7 w-7",
            )}
          >
            <Icon
              className={cn(
                "text-[color:var(--tile-tone)]",
                featured ? "h-4 w-4" : compact ? "h-3 w-3" : "h-3.5 w-3.5",
              )}
            />
          </span>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {live && (
            <span
              aria-hidden
              className="h-1 w-1 shrink-0 rounded-full bg-[color:var(--tile-tone)] dot-pulse"
            />
          )}
          <StatLabel className={compact ? "line-clamp-2 min-w-0 leading-tight" : "min-w-0 truncate"}>{label}</StatLabel>
          {onClick && (
            <ArrowUpRight
              className="pointer-events-none ml-auto h-3 w-3 shrink-0 text-[color:var(--tile-tone)] opacity-0 transition-opacity duration-200 group-hover:opacity-100"
            />
          )}
        </div>
      </div>

      <div
        className={cn(
          "mt-2 min-w-0 truncate font-mono font-semibold leading-none tracking-tight tabular-nums text-foreground",
          featured ? "text-[1.55rem]" : compact ? "text-[1.2rem]" : "text-[1.4rem]",
        )}
      title={typeof value === "string" || typeof value === "number" ? String(value) : undefined}
      >
        {value}
      </div>

      {hint && (
        <div
          className={cn(
            "metric-hint mt-1 flex items-center gap-1 text-caption leading-snug break-words",
            trend === "up" && "text-success",
            trend === "down" && "text-destructive",
            trend === "flat" && "text-muted-foreground",
          )}
        >
          {hint}
        </div>
      )}

      {meter && (
        <div className="mt-auto pt-3">
          <div className="h-1 w-full overflow-hidden rounded-full bg-border">
            <div
              className={cn(
                "h-full rounded-full transition-[width] duration-500",
                // Inherit the card's accent (`--tile-tone`, set by tone/accentVar)
                // so the meter always matches its card; fall back to cyan when
                // neutral, or honour an explicit meter tone override.
                meter.tone ? METER_TONE[meter.tone] : "bg-[color:var(--tile-tone,var(--color-primary))]",
              )}
              style={{ width: `${Number.isFinite(meter.value) ? Math.max(0, Math.min(100, meter.value)) : 0}%` }}
            />
          </div>
        </div>
      )}
    </Comp>
  );
}
