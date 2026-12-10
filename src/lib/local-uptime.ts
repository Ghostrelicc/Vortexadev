import { useEffect, useRef, useState } from "react";

const KEY = "grvpn.uptime.baseline";

type Baseline = { base: number; at: number };

function read(): Baseline | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Baseline;
    if (!Number.isFinite(v?.base) || !Number.isFinite(v?.at)) return null;
    return v;
  } catch {
    return null;
  }
}

function write(v: Baseline) {
  try { window.localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* ignore */ }
}

/**
 * Uptime ticks locally once per second from the last reported baseline, which
 * is cached in localStorage so a page reload keeps counting instead of waiting
 * for the next heartbeat. Whenever the server reports a value we re-anchor.
 */
export function useLocalUptime(serverSeconds?: number | null): number | null {
  const baseRef = useRef<Baseline | null>(null);
  const [, force] = useState(0);

  // Re-anchor whenever a fresh server value arrives (or on first hydration).
  useEffect(() => {
    if (serverSeconds == null || !Number.isFinite(serverSeconds)) return;
    baseRef.current = { base: Math.max(0, Number(serverSeconds)), at: Date.now() };
    write(baseRef.current);
    force((n) => n + 1);
  }, [serverSeconds]);

  useEffect(() => {
    if (!baseRef.current) baseRef.current = read();
    const id = setInterval(() => force((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const b = baseRef.current;
  if (!b) return null;
  return b.base + Math.max(0, (Date.now() - b.at) / 1000);
}
