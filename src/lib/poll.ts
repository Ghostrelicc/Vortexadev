// Shared browser polling helper.
//
// Every background store used to run its own bare `setInterval`, which kept
// hammering the panel API in tabs that were minimised or sitting in another
// window for hours. On a long-lived panel that is pure wasted CPU on both ends
// — the reason a tab left open overnight felt slower than a fresh one.
//
// This helper:
//  • skips ticks while `document.hidden` (no request at all),
//  • refreshes once immediately when the tab becomes visible again,
//  • never overlaps two runs of the same poller,
//  • Phase 4: collapses to a slow safety-net cadence while the SSE push
//    channel is connected, and refreshes on the pushed event instead.
//
// That last point is what actually removes the 8 s loops (PROMPT.md §5.3):
// callers do not change, but a panel with a live stream stops polling for
// anything the stream already tells it about.

import { subscribeRealtime, onRealtimeStatus, type RealtimeKind } from "@/lib/realtime-client";

export interface PollOptions {
  /**
   * Push events that make this poller's data stale. When the stream is
   * connected, the poller runs on `idleMs` and refreshes immediately whenever
   * one of these arrives. Omit to keep plain interval polling.
   */
  pushKinds?: RealtimeKind[];
  /** Safety-net cadence while pushing. Defaults to 60 s (or `ms`, if slower). */
  idleMs?: number;
  /**
   * Refresh on ANY push message, throttled (default 2 s), on top of `pushKinds`.
   *
   * Narrow `pushKinds` + connected-mode means a store sits on the 60 s safety
   * net whenever the server misses that one broadcast for that one node/account
   * — which is exactly why node traffic cards read "frozen" while the dashboard
   * (which invalidates on every stream message) stayed live. Opting in gives a
   * store the dashboard's freshness without hammering the API.
   */
  refreshOnAnyPush?: boolean;
  /** Throttle for `refreshOnAnyPush`. Defaults to 2 s. */
  anyPushThrottleMs?: number;
}

export function startPoll(
  fn: () => void | Promise<void>,
  ms: number,
  opts: PollOptions = {},
): () => void {
  if (typeof window === "undefined") return () => {};
  let running = false;
  let stopped = false;
  let timer: number | null = null;
  let pushing = false;

  const idleMs = Math.max(ms, opts.idleMs ?? 60_000);

  const run = async () => {
    if (stopped || running) return;
    if (typeof document !== "undefined" && document.hidden) return;
    running = true;
    try { await fn(); } catch { /* transient API/network error — next tick retries */ }
    finally { running = false; }
  };

  const arm = (interval: number) => {
    if (timer != null) window.clearInterval(timer);
    timer = window.setInterval(() => void run(), interval);
  };

  void run();
  arm(ms);

  const onVisible = () => { if (!document.hidden) void run(); };
  document.addEventListener("visibilitychange", onVisible);

  // Push wiring is opt-in per caller, so a poller for data the stream does
  // not cover keeps its own cadence.
  let offEvents: (() => void) | null = null;
  let offStatus: (() => void) | null = null;
  let watchdog: number | null = null;
  let lastPush = Date.now();
  let sawKindPush = false;
  if ((opts.pushKinds && opts.pushKinds.length > 0) || opts.refreshOnAnyPush) {
    const kinds = new Set<RealtimeKind>(opts.pushKinds ?? []);
    const anyThrottle = Math.max(500, opts.anyPushThrottleMs ?? 2_000);
    let lastAny = 0;
    // Watchdog: "connected" only proves the SSE socket is open, not that this
    // data kind is still being broadcast. A node whose heartbeat handler skips
    // the emit (or a degraded tab that never flips back to disconnected) left
    // node traffic cards frozen for a minute at a time while the account page —
    // which fetches directly — kept updating. If nothing has arrived for this
    // kind within the idle window, treat the channel as degraded and fall back
    // to the fast interval until a push event actually shows up again.
    const armWatchdog = () => {
      if (watchdog != null) window.clearInterval(watchdog);
      watchdog = window.setInterval(() => {
        if (stopped || !pushing) return;
        if (Date.now() - lastPush > idleMs) arm(ms);
      }, Math.max(2_000, Math.floor(idleMs / 4)));
    };
    offStatus = onRealtimeStatus((connected) => {
      if (stopped || connected === pushing) return;
      pushing = connected;
      lastPush = Date.now();
      // An open stream is not proof that this data kind is broadcast at all:
      // on installs where node reports are received by the other panel
      // process, usage events never arrive on this stream. Stay on the normal
      // cadence until a matching push has actually been seen.
      arm(connected && sawKindPush ? idleMs : ms);
      if (connected) armWatchdog();
      else if (watchdog != null) { window.clearInterval(watchdog); watchdog = null; }
    });
    offEvents = subscribeRealtime((event) => {
      if (stopped) return;
      if (!kinds.has(event.kind)) {
        if (!opts.refreshOnAnyPush) return;
        if (typeof document !== "undefined" && document.hidden) return;
        const now = Date.now();
        if (now - lastAny < anyThrottle) return;
        lastAny = now;
        void run();
        return;
      }
      // A real push proves the channel is live for this kind — restore the
      // slow safety-net cadence if the watchdog had demoted us.
      lastPush = Date.now();
      sawKindPush = true;
      if (pushing) arm(idleMs);
      void run();
    });
  }


  return () => {
    stopped = true;
    if (timer != null) window.clearInterval(timer);
    if (watchdog != null) window.clearInterval(watchdog);
    document.removeEventListener("visibilitychange", onVisible);
    offEvents?.();
    offStatus?.();
  };
}
