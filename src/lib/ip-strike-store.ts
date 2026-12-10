// Live IP-strike badges, mirrored from the fleet feed.
//
// The badge must appear the moment a strike lands and disappear on its own the
// moment the cooldown expires (or an admin clears it), so this store polls the
// same snapshot the enforcement decides on — no separate source of truth.

import { useEffect, useState } from "react";
import { getFeed, type IpStrikeBadge } from "./node-feed";
import { startPoll } from "./poll";

let cache: Record<string, IpStrikeBadge> = {};
let started = false;
const subs = new Set<(v: Record<string, IpStrikeBadge>) => void>();

async function pull() {
  const feed = await getFeed();
  const next = feed.ipStrikes ?? {};
  if (next === cache) return;
  cache = next;
  for (const fn of subs) fn(cache);
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  startPoll(pull, 10_000, { pushKinds: ["node.status", "fleet.alert"] });
}

export function useIpStrikes(): Record<string, IpStrikeBadge> {
  const [value, setValue] = useState(cache);
  useEffect(() => {
    start();
    subs.add(setValue);
    setValue(cache);
    return () => {
      subs.delete(setValue);
    };
  }, []);
  return value;
}

/** The strike of ONE account, matched by any of its known names. */
export function ipStrikeFor(
  all: Record<string, IpStrikeBadge>,
  ...names: Array<string | undefined>
): IpStrikeBadge | null {
  for (const name of names) {
    if (name && all[name]) return all[name];
  }
  return null;
}

/** Remaining cooldown of a strike (ms). 0 once nothing is pending. */
export function strikeRemainingMs(row: IpStrikeBadge, now = Date.now()): number {
  return Math.max(0, Math.max(row.bannedUntil, row.cooldownUntil) - now);
}

export function fmtRemaining(ms: number): string {
  if (ms <= 0) return "0m";
  const mins = Math.ceil(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}
