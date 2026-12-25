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
    <div className={cn("mono text-[1.5rem] font-semibold leading-none tracking-tight tabular-nums text-foreground", className)}>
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

/** Tone → lit icon-badge colours. */
const BADGE_TONE: Record<Tone, string> = {
  primary: "border-primary/30 bg-primary/12 text-primary",
  success: "border-success/30 bg-success/12 text-success",
  warning: "border-warning/30 bg-warning/12 text-warning",
  destructive: "border-destructive/30 bg-destructive/12 text-destructive",
  info: "border-info/30 bg-info/12 text-info",
};

/** Tone → text colour for icons / the drill-in arrow / accents. */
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
  const toneStyle = categorical ? ({ "--tile-tone": accentVar } as CSSProperties) : undefined;
  const accentText = tone ? TEXT_TONE[tone] : categorical ? "text-[color:var(--tile-tone)]" : undefined;

  return (
    <Comp
      {...(onClick ? { type: "button" as const, onClick } : {})}
      style={toneStyle}
      className={cn(
        "group relative flex min-w-0 w-full flex-col gap-3 p-4 text-left",
        tone ? cn("stat-tile-tinted", TILE_TONE[tone]) : categorical ? "stat-tile-tinted" : "stat-tile",
        onClick &&
          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 hover:-translate-y-px",
        className,
      )}
    >
      <div className="flex items-center gap-2">
        {Icon && (
          <span className={cn("icon-chip shrink-0", accentText ?? "text-primary")}><Icon
            className={cn(
              "h-3.5 w-3.5 shrink-0 transition-colors",
              accentText ?? "text-muted-foreground group-hover:text-primary",
            )}
          /></span>
        )}
        <StatLabel className="min-w-0 break-words">{label}</StatLabel>
        <div className="ml-auto flex items-center gap-1">
          {action}
          {onClick && !action && (
            <ArrowUpRight
              className={cn(
                "h-3.5 w-3.5 opacity-0 transition-all duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100",
                accentText ?? "text-primary",
              )}
            />
          )}
        </div>
      </div>

      <div className="tabular-nums min-w-0 break-words text-[1.75rem] font-semibold leading-tight tabular-nums text-foreground">
        {value}
      </div>
      {hint && (
        <div
          className={cn(
            "text-xs font-medium leading-snug break-words",
            trend === "up" && "text-success",
            trend === "down" && "text-destructive",
            trend === "flat" && "text-muted-foreground",
          )}
        >
          {hint}
        </div>
      )}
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
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("stat-tile flex flex-col gap-1 p-3.5", className)}>
      <StatLabel className="truncate">{label}</StatLabel>
      <div className="mono text-lg font-semibold leading-none tracking-tight tabular-nums text-foreground">{value}</div>
      {hint && <div className="text-[11px] leading-snug text-muted-foreground">{hint}</div>}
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
  // The effective tone: explicit `tone` wins; `accent` implies cyan; else none.
  const activeTone: Tone | undefined = tone ?? (accent ? "primary" : undefined);
  // A categorical accent only applies when no semantic tone claimed the card.
  const categorical = !activeTone && !!accentVar;
  const toneStyle = categorical ? ({ "--tile-tone": accentVar } as CSSProperties) : undefined;

  return (
    <Comp
      {...(onClick ? { type: "button" as const, onClick } : {})}
      style={toneStyle}
      className={cn(
        "group relative flex min-w-0 w-full flex-col text-left",
        featured
          ? "card-raised"
          : activeTone
            ? cn("stat-tile-tinted", TILE_TONE[activeTone])
            : categorical
              ? "stat-tile-tinted"
              : "stat-tile before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-foreground/[0.07] before:to-transparent",
        // No fixed height — compact padding sets the rhythm and content sets the
        // height, so cards adapt to what they carry instead of a shared floor.
        featured ? "p-5" : compact ? "p-3.5" : "p-4",
        onClick &&
          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 hover:-translate-y-px",
        className,
      )}
    >
      {onClick && (
        <ArrowUpRight
          className={cn(
            "pointer-events-none absolute right-3 top-3 h-3.5 w-3.5 opacity-0 transition-opacity duration-200 group-hover:opacity-100",
            activeTone ? TEXT_TONE[activeTone] : categorical ? "text-[color:var(--tile-tone)]" : "text-primary",
          )}
        />
      )}

      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.5">
          {live && (
            <span
              aria-hidden
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full dot-pulse",
                activeTone
                  ? cn(
                      activeTone === "primary" && "bg-primary text-primary",
                      activeTone === "success" && "bg-success text-success",
                      activeTone === "warning" && "bg-warning text-warning",
                      activeTone === "destructive" && "bg-destructive text-destructive",
                      activeTone === "info" && "bg-info text-info",
                    )
                  : categorical
                    ? "bg-[color:var(--tile-tone)] text-[color:var(--tile-tone)]"
                    : "bg-success text-success",
              )}
            />
          )}
          <StatLabel className={compact ? "line-clamp-2 leading-tight" : "truncate"}>{label}</StatLabel>
        </div>
        {Icon && (
          <span
            className={cn(
              "flex shrink-0 items-center justify-center rounded-lg border transition-colors",
              featured ? "h-9 w-9" : compact ? "h-7 w-7" : "h-8 w-8",
              activeTone
                ? BADGE_TONE[activeTone]
                : categorical
                  ? "tone-badge"
                  : "border-border/70 bg-background/40 text-muted-foreground group-hover:border-primary/40 group-hover:text-primary",
            )}
          >
            <Icon className={featured ? "h-[18px] w-[18px]" : compact ? "h-3.5 w-3.5" : "h-4 w-4"} />
          </span>
        )}
      </div>

      <div
        className={cn(
          "mt-3 min-w-0 truncate font-semibold leading-none tracking-tight tabular-nums",
          featured ? "text-[1.9rem] text-gradient-accent" : compact ? "text-xl text-foreground" : "text-[1.55rem] text-foreground",
        )}
      title={typeof value === "string" || typeof value === "number" ? String(value) : undefined}
      >
        {value}
      </div>

      {hint && (
        <div
          className={cn(
            "metric-hint mt-1 flex items-center gap-1 text-xs font-medium leading-snug break-words",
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
