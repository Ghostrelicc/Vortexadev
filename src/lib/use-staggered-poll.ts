// Staggered polling hook for the few loops that are too stateful to express as
// a plain `useQuery` (they fan out into several stores on each tick).
//
// The bug it fixes: `useEffect(() => { void load(); setInterval(load, 5000) })`
// fires its first request in the SAME event-loop tick the component mounts.
// Twenty cards mounting on a navigation therefore produce twenty simultaneous
// requests, and then stay phase-locked forever, spiking the backend every 5s.
//
// This hook:
//  • delays the first run by an index-based offset (each mounted poller gets
//    the next slot, ~120ms apart) plus a small random jitter,
//  • jitters the interval itself so pollers never re-converge,
//  • skips ticks while the tab is hidden and refreshes once on re-show,
//  • never overlaps two runs of the same poller,
//  • cancels cleanly on unmount.

import { useEffect, useRef } from "react";

import { nextOffset } from "./staggered-query";
export { nextOffset };

/**
 * Imperative variant for effects that already manage their own `alive` flag.
 * Returns a stop function. Same staggering, jitter, visibility skipping and
 * overlap protection as {@link useStaggeredPoll}.
 */
export function startStaggeredPoll(
  fn: () => void | Promise<void>,
  intervalMs: number,
  opts: { immediate?: boolean } = {},
): () => void {
  if (typeof window === "undefined") return () => {};
  let stopped = false;
  let running = false;
  let timer: number | null = null;
  let starter: number | null = null;

  const run = async () => {
    if (stopped || running) return;
    if (typeof document !== "undefined" && document.hidden) return;
    running = true;
    try {
      await fn();
    } catch {
      /* transient — the next tick retries */
    } finally {
      running = false;
    }
  };

  const begin = () => {
    if (stopped) return;
    void run();
    const period = Math.round(intervalMs * (0.9 + Math.random() * 0.3));
    timer = window.setInterval(() => void run(), period);
  };

  if (opts.immediate) begin();
  else starter = window.setTimeout(begin, nextOffset());

  const onVisible = () => { if (!document.hidden) void run(); };
  document.addEventListener("visibilitychange", onVisible);

  return () => {
    stopped = true;
    if (timer != null) window.clearInterval(timer);
    if (starter != null) window.clearTimeout(starter);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

export function useStaggeredPoll(
  fn: () => void | Promise<void>,
  intervalMs: number,
  deps: unknown[] = [],
  opts: { immediate?: boolean; enabled?: boolean } = {},
) {
  const { immediate = false, enabled = true } = opts;
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    let stopped = false;
    let running = false;
    let timer: number | null = null;
    let starter: number | null = null;

    const run = async () => {
      if (stopped || running) return;
      if (typeof document !== "undefined" && document.hidden) return;
      running = true;
      try {
        await fnRef.current();
      } catch {
        /* transient — the next tick retries */
      } finally {
        running = false;
      }
    };

    const arm = () => {
      if (stopped) return;
      // ±20% jitter keeps independent pollers de-phased for good.
      const period = Math.round(intervalMs * (0.9 + Math.random() * 0.3));
      timer = window.setInterval(() => void run(), period);
    };

    const begin = () => {
      void run();
      arm();
    };

    if (immediate) begin();
    else starter = window.setTimeout(begin, nextOffset());

    const onVisible = () => {
      if (!document.hidden) void run();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      stopped = true;
      if (timer != null) window.clearInterval(timer);
      if (starter != null) window.clearTimeout(starter);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, enabled, ...deps]);
}
