// Fleet-wide delivery capacity for GRVPN — client view.
//
// The math itself now lives in `fleet-math.ts` and is executed by the PANEL
// SERVER (`fleet.server.ts` + `getFleetCapacity`) over the durable node
// registry and benchmark mirror, so every admin sees one number and it exists
// even with no browser open. This module is the read/write surface for the UI:
// it queries the server and falls back to computing locally from the browser
// stores when the server call fails (preview, offline panel).

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getBench, pruneBench } from "./node-bench-store";
import { type NodeRow } from "./nodes-store";
import {
  computeFleetCapacity as computeFleetCapacityPure,
  normaliseCapacitySettings,
  type CapacityBench,
  type CapacitySettings,
  type FleetCapacity,
} from "./fleet-math";
import { getFleetCapacity, setFleetCapacitySettings } from "./fleet.functions";

export type { CapacityContribution, FleetCapacity, CapacitySettings } from "./fleet-math";

const SETTINGS_KEY = "grvpn.capacity.plan.v1";

/** Local snapshot of the server-held plan settings (mirrored both ways). */
export function getCapacitySettings(): CapacitySettings {
  if (typeof localStorage === "undefined") return normaliseCapacitySettings(null);
  try {
    return normaliseCapacitySettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null"));
  } catch {
    return normaliseCapacitySettings(null);
  }
}

export function setCapacitySettings(v: CapacitySettings) {
  const next = normaliseCapacitySettings(v);
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* quota */
  }
  // Authoritative copy: the server recomputes capacity from it for everyone.
  void setFleetCapacitySettings({ data: next }).catch(() => {
    /* mirrored locally */
  });
  if (typeof window !== "undefined") window.dispatchEvent(new Event("grvpn:capacity"));
}

function localBench(rows: NodeRow[]): Record<string, CapacityBench | undefined> {
  const out: Record<string, CapacityBench | undefined> = {};
  for (const r of rows) out[r.id] = getBench(r.id).bench;
  return out;
}

/** Local fallback — identical math, browser-held inputs. */
export function computeFleetCapacity(
  rows: NodeRow[],
  settings?: Partial<CapacitySettings>,
): FleetCapacity {
  return computeFleetCapacityPure(rows, localBench(rows), {
    ...getCapacitySettings(),
    ...settings,
  });
}

/** Live fleet capacity. Server-computed, with a local recompute as fallback. */
export function useFleetCapacity(rows: NodeRow[]): FleetCapacity {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    const id = window.setInterval(bump, 10_000);
    window.addEventListener("storage", bump);
    window.addEventListener("grvpn:capacity", bump);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("storage", bump);
      window.removeEventListener("grvpn:capacity", bump);
    };
  }, []);
  const sig = rows.map((r) => `${r.id}:${r.status}`).join("|");
  // Deleted nodes must stop counting: drop their stored benchmark.
  useEffect(() => {
    if (rows.length) pruneBench(rows.map((r) => r.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  const { data } = useQuery({
    queryKey: ["fleet-capacity"],
    queryFn: () => getFleetCapacity(),
    refetchInterval: 15_000,
    staleTime: 10_000,
    retry: false,
  });

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const local = useMemo(() => computeFleetCapacity(rows), [sig, tick]);
  // The server only knows about nodes that reached the durable registry; if it
  // reports none while this browser has rows, the local view is the truthful one.
  return data?.capacity && data.capacity.totalNodes > 0 ? data.capacity : local;
}
