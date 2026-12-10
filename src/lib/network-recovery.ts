// Recover the panel after the computer's network changes.
//
// Connecting or disconnecting a VPN on the admin's own computer moves every
// open connection to a different route. Requests and streams that were sent
// over the old route never get an answer, yet the browser keeps them "open":
// the tab sat on "Reconnecting…" and stopped loading, while a second browser
// profile (with its own fresh connections) worked fine.
//
// On every network change — and whenever the panel notices it cannot reach
// its own server — we cut those dead requests loose, reopen the live-update
// streams and refetch, so the tab heals by itself within seconds.
import type { QueryClient } from "@tanstack/react-query";
import { abortAllRequests } from "./api";
import { reconnectRealtime } from "./realtime-client";
import { reconnectWSFeed } from "./ws-feed";

const MIN_GAP_MS = 3_000;
let lastRecoveryAt = 0;

/** Pure throttle rule so tests can pin it. */
export function shouldRecover(now: number, last: number, force = false): boolean {
  return force || now - last >= MIN_GAP_MS;
}

export function recoverConnections(queryClient?: QueryClient | null, force = false): boolean {
  if (typeof window === "undefined") return false;
  const now = Date.now();
  if (!shouldRecover(now, lastRecoveryAt, force)) return false;
  lastRecoveryAt = now;
  abortAllRequests();
  reconnectRealtime();
  reconnectWSFeed();
  // A real network change refetches everything on screen; the "server looks
  // unreachable" path only retries what already failed, so a genuine panel
  // restart does not trigger a refetch storm every few seconds.
  void queryClient?.invalidateQueries(
    force ? undefined : { predicate: (q) => q.state.status === "error" },
  );
  return true;
}

type NetInfo = EventTarget & { type?: string; effectiveType?: string };

/** Listen for the browser's own network-change signals. Returns a cleanup. */
export function installNetworkRecovery(queryClient: QueryClient): () => void {
  if (typeof window === "undefined") return () => {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Network events fire in bursts while the adapter settles: act once, shortly
  // after the last one, when the new route is actually usable.
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      recoverConnections(queryClient, true);
    }, 800);
  };
  const conn = (navigator as Navigator & { connection?: NetInfo }).connection;
  window.addEventListener("online", schedule);
  conn?.addEventListener?.("change", schedule);
  return () => {
    if (timer) clearTimeout(timer);
    window.removeEventListener("online", schedule);
    conn?.removeEventListener?.("change", schedule);
  };
}
