import { useEffect, useRef, useState } from "react";
import {
  isRealtimeConnected,
  onRealtimeStatus,
  subscribeRealtime,
  type RealtimeEvent,
  type RealtimeKind,
} from "@/lib/realtime-client";

/**
 * Phase 4 — subscribe a screen to pushed patches.
 *
 * `connected` is the signal that lets a screen drop its polling interval:
 *
 *   const { connected } = useRealtime(["node.status"], onEvent);
 *   useQuery({ ..., refetchInterval: connected ? false : 8_000 });
 */
export function useRealtime(
  kinds: RealtimeKind[] | undefined,
  onEvent: (event: RealtimeEvent) => void,
): { connected: boolean; lastEventAt: number | null } {
  const [connected, setConnected] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);

  // Keep the latest callback without resubscribing on every render.
  const cb = useRef(onEvent);
  cb.current = onEvent;
  const wanted = useRef<RealtimeKind[] | undefined>(kinds);
  wanted.current = kinds;

  useEffect(() => {
    setConnected(isRealtimeConnected());
    const offStatus = onRealtimeStatus(setConnected);
    const off = subscribeRealtime((event) => {
      const filter = wanted.current;
      if (filter && filter.length > 0 && !filter.includes(event.kind)) return;
      if (event.kind !== "ping") setLastEventAt(event.at);
      cb.current(event);
    });
    return () => {
      off();
      offStatus();
    };
  }, []);

  return { connected, lastEventAt };
}

/**
 * Polling interval that switches itself off while the push channel is live.
 * Screens pass the result straight to TanStack Query's `refetchInterval`.
 */
export function usePushAwareInterval(fallbackMs = 8_000): number | false {
  const { connected } = useRealtime(undefined, () => {});
  return connected ? false : fallbackMs;
}
