import { useEffect, useRef, useState } from "react";
import { formatBytes } from "@/lib/api";

const DURATION = 900;

function prefersReducedMotion() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Slow → fast → slow. Values glide instead of snapping/blinking. */
const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

/**
 * Animates a number from its previous value to the real one and then STOPS.
 *
 * The previous implementation added `Math.random()` noise on every animation
 * frame and never cancelled its rAF loop, so every figure on the panel danced
 * around a fake value forever and kept the main thread busy. Readouts are
 * measured data: they only move when the websocket feed reports a new value.
 */
export function useSmoothNumber(target: number, _options: { duration?: number; jitter?: boolean; jitterRange?: number } = {}): number {
  const duration = _options.duration ?? DURATION;
  const safe = Number.isFinite(target) ? target : 0;
  const [value, setValue] = useState(safe);
  const fromRef = useRef(safe);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const from = fromRef.current;
    if (from === safe) return;

    if (prefersReducedMotion() || duration <= 0) {
      fromRef.current = safe;
      setValue(safe);
      return;
    }

    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const v = from + (safe - from) * easeInOutCubic(t);
      setValue(v);
      if (t < 1) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        fromRef.current = safe;
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      fromRef.current = safe;
    };
  }, [safe, duration]);

  return value;
}

export function SmoothBytes({ value, className }: { value: number; className?: string; jitter?: boolean }) {
  const v = useSmoothNumber(value);
  return <span className={className}>{formatBytes(v)}</span>;
}

export function SmoothCount({ value, className }: { value: number; className?: string; jitter?: boolean }) {
  const v = useSmoothNumber(value);
  return <span className={className}>{Math.round(v)}</span>;
}

export function SmoothNumber({
  value, format, className,
}: { value: number; format: (n: number) => string; className?: string; jitter?: boolean }) {
  const v = useSmoothNumber(value);
  return <span className={className}>{format(v)}</span>;
}

/**
 * Renders a measured string. It used to remount on every change with a
 * fade-in, which made fast-updating readouts blink harshly. Now it keeps the
 * same node and only cross-fades opacity briefly.
 */
export function SmoothText({ children, className }: { children: React.ReactNode; className?: string }) {
  const key = String(children ?? "");
  const [shown, setShown] = useState(key);
  const [dim, setDim] = useState(false);
  useEffect(() => {
    if (key === shown) return;
    if (prefersReducedMotion()) { setShown(key); return; }
    setDim(true);
    const t = setTimeout(() => { setShown(key); setDim(false); }, 90);
    return () => clearTimeout(t);
  }, [key, shown]);
  return (
    <span
      className={cn("inline-block transition-opacity duration-200 ease-in-out", className)}
      style={{ opacity: dim ? 0.55 : 1 }}
    >
      {shown}
    </span>
  );
}

function cn(...classes: (string | undefined | boolean)[]) {
  return classes.filter(Boolean).join(" ");
}
