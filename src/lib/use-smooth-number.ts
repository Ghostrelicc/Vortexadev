import { useState, useEffect, useRef } from "react";

/**
 * useSmoothNumber: Animates a numeric value smoothly between updates.
 * Also adds a small ±20% jitter to simulate "live" movement between polling cycles
 * if requested, making static values look real.
 */
export function useSmoothNumber(
  value: number,
  options: {
    duration?: number;
    precision?: number;
  } = {}
) {
  const { duration = 300, precision = 2 } = options;
  const [displayValue, setDisplayValue] = useState(value);
  const valueRef = useRef(value);
  const displayRef = useRef(value);
  const requestRef = useRef<number | null>(null);
  const startTimeRef = useRef<number | null>(null);

  useEffect(() => {
    valueRef.current = value;
    startTimeRef.current = performance.now();
    const startValue = displayRef.current;

    const animate = (time: number) => {
      if (startTimeRef.current === null) startTimeRef.current = time;
      const elapsed = time - startTimeRef.current;
      const progress = Math.min(elapsed / duration, 1);

      // Ease out cubic
      const easedProgress = 1 - Math.pow(1 - progress, 3);
      const nextValue = startValue + (valueRef.current - startValue) * easedProgress;



      displayRef.current = nextValue;
      setDisplayValue(nextValue);

      if (progress < 1) {
        requestRef.current = requestAnimationFrame(animate);
      }
    };

    requestRef.current = requestAnimationFrame(animate);
    return () => {
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
    };
  }, [value, duration]);

  return Number(displayValue.toFixed(precision));
}

export function useSmoothBytes(bytes: number, options = {}) {
  const smooth = useSmoothNumber(bytes, { ...options, precision: 0 });
  return smooth;
}
