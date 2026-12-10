// Shared TanStack Query definitions for data that used to be polled by each
// card with its own `fetch` + `setInterval`.
//
// The problem with bespoke timers: ten cards asking for the same heartbeat
// snapshot meant ten independent requests firing in the same tick on mount,
// with no dedup and no cancellation on unmount. Routing them through Query
// gives us both for free — one in-flight request per query key, shared by
// every subscriber, torn down when the last one unmounts.
//
// Everything here is read-only polling. Mutations stay where they are.

import { useQuery } from "@tanstack/react-query";
import { getBeats } from "@/lib/node-feed";
import { fetchServerNodeHistory } from "@/lib/fleet-history-store";
import { req } from "@/lib/api";

/**
 * Spread refetches out over a small window.
 *
 * Twenty cards mounting together with the same `refetchInterval` stay in
 * lockstep forever: every tick they all fire in the same event-loop turn and
 * the backend sees a spike instead of a steady trickle. A per-subscriber
 * jitter of up to ~25% de-phases them permanently.
 */
export function jitter(ms: number, spread = 0.25): number {
  return Math.round(ms * (1 + Math.random() * spread));
}

/* ------------------------------------------------------------------ beats */

export const beatsQueryKey = ["panel", "beats"] as const;

/** Fleet heartbeat snapshot. Shared by the map, provision progress, service
 *  cards and the NIC sections — one request for all of them. */
export function useBeatsQuery<T = any>(intervalMs = 5_000, enabled = true) {
  return useQuery({
    queryKey: beatsQueryKey,
    queryFn: async () => (await getBeats<T>()) ?? {},
    refetchInterval: jitter(intervalMs),
    staleTime: Math.floor(intervalMs / 2),
    enabled,
    placeholderData: (prev: any) => prev,
  });
}

/* ------------------------------------------------------- node NIC history */

export function nodeHistoryQueryKey(nodeId?: string) {
  return ["panel", "node-history", nodeId ?? "__all__"] as const;
}

/** Panel-accrued hourly NIC buckets. `nodeId` omitted = whole fleet. */
export function useServerNodeHistoryQuery(nodeId?: string, intervalMs = 30_000) {
  return useQuery({
    queryKey: nodeHistoryQueryKey(nodeId),
    queryFn: () => fetchServerNodeHistory(nodeId as any),
    refetchInterval: jitter(intervalMs),
    staleTime: Math.floor(intervalMs / 2),
    placeholderData: (prev: any) => prev,
  });
}

/* ------------------------------------------------------------ ip strikes */

export interface IpStrikeOffendingIp {
  ip: string;
  until: number;
  remainingMs: number;
}

export interface IpStrikeRow {
  user: string;
  strikes: number;
  limit?: number;
  offendingIps?: IpStrikeOffendingIp[];
  accountBanned?: boolean;
  accountBanRemainingMs?: number;
  cooldownRemainingMs?: number;
  lastAt?: number;
  cooldownUntil?: number;
  suspended?: boolean;
  lastIps?: string[];
  telegramId?: string;
}

export interface IpStrikeAppeal {
  id: string;
  user: string;
  telegramId?: string;
  at: number;
  message?: string;
  status: "open" | "resolved";
  adminReply?: string;
  decision?: "reactivated" | "deleted" | "rejected";
}

export interface IpStrikePayload {
  rows: IpStrikeRow[];
  appeals: IpStrikeAppeal[];
}

export const ipStrikesQueryKey = ["panel", "ip-strikes"] as const;

async function fetchIpStrikes(): Promise<IpStrikePayload> {
  const j = await req<Partial<IpStrikePayload>>("/panel/ip-strikes");
  return {
    rows: Array.isArray(j?.rows) ? j.rows : [],
    appeals: Array.isArray(j?.appeals) ? j.appeals : [],
  };
}

/** Both the admin strike card and the multi-login review desk read this — same
 *  key, so they share a single request no matter how they are mounted. */
export function useIpStrikesQuery(intervalMs = 10_000) {
  return useQuery({
    queryKey: ipStrikesQueryKey,
    queryFn: fetchIpStrikes,
    refetchInterval: jitter(intervalMs),
    staleTime: Math.floor(intervalMs / 2),
    placeholderData: (prev: any) => prev,
  });
}
