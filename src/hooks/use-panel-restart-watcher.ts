import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, errorStatus } from "@/lib/api";
import { recoverConnections } from "@/lib/network-recovery";

/** The request never got a usable answer: offline, timed out, network
 *  changed, or nginx answering 502/503/504 while the backend restarts.
 *  Anything else (401, 404, 500 with a body) means the server IS reachable. */
export function looksLikeRestart(err: unknown): boolean {
  const status = errorStatus(err);
  if (status === 0) return true;
  return status === 502 || status === 503 || status === 504;
}

/** Pure decision, exported for tests: the banner shows only while BOTH polls
 *  fail to reach the server (and at least one has actually failed). One poll
 *  answering is proof the panel is reachable, so the banner clears. */
export function isPanelUnreachable(
  settings: { failed: boolean; neverAnswered: boolean },
  status: { failed: boolean; neverAnswered: boolean },
): boolean {
  const down = (s: { failed: boolean; neverAnswered: boolean }) => s.failed || s.neverAnswered;
  return down(settings) && down(status) && (settings.failed || status.failed);
}

const SHOW_RELOAD_AFTER_MS = 15_000;
let unreachableSince: number | null = null;

export function usePanelRestartWatcher() {
  const queryClient = useQueryClient();
  const settingsQ = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.settings.get(),
    refetchInterval: 5_000,
    retry: 1,
  });
  const statusQ = useQuery({
    queryKey: ["status"],
    queryFn: () => api.system.status(),
    refetchInterval: 5_000,
    retry: 1,
  });

  const restarting = isPanelUnreachable(
    { failed: settingsQ.isError && looksLikeRestart(settingsQ.error), neverAnswered: settingsQ.isPending },
    { failed: statusQ.isError && looksLikeRestart(statusQ.error), neverAnswered: statusQ.isPending },
  );

  // The moment the panel looks unreachable, drop every request/stream that
  // may be stuck on a dead route (VPN just connected/disconnected) and retry
  // on fresh connections. Repeats at most every few seconds while it lasts.
  const lastErrorAt = Math.max(settingsQ.errorUpdatedAt, statusQ.errorUpdatedAt);
  useEffect(() => {
    if (restarting) recoverConnections(queryClient);
  }, [restarting, lastErrorAt, queryClient]);

  // After a while, offer a manual reload instead of spinning forever. The
  // start time lives outside the component so a layout remount (session
  // re-check, route error) does not restart the countdown.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!restarting) return;
    if (unreachableSince === null) unreachableSince = Date.now();
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [restarting]);
  useEffect(() => {
    if (settingsQ.isSuccess || statusQ.isSuccess) unreachableSince = null;
  }, [settingsQ.isSuccess, statusQ.isSuccess, settingsQ.dataUpdatedAt, statusQ.dataUpdatedAt]);

  const offerReload =
    restarting && unreachableSince !== null && now - unreachableSince >= SHOW_RELOAD_AFTER_MS;
  return { restarting, offerReload };
}
