// Fleet benchmark on panel boot.
//
// Capacity numbers (usable Mbps / TiB per month) are only trustworthy while
// they're fresh: after a panel restart or update the fleet may have new
// nodes, new plans, or a rebuilt network path. This watcher detects a *new*
// panel boot (derived from the panel's own reported uptime) and re-benchmarks
// every reachable node one at a time — sequential by design, because parallel
// speedtests contend for the same uplink and skew every result low.
//
// It never runs twice for the same boot, and it skips disabled nodes.

import { useEffect, useRef } from "react";
import { api } from "@/lib/api";
import { getBeats } from "@/lib/node-feed";
import { withMasterBeat } from "@/lib/master-beat";
import { listNodes, liveStatus, isNodeUp } from "@/lib/nodes-store";
import { benchmarkAllNodes, getBench, type SysSample } from "@/lib/node-bench-store";

// Remote node self-benchmarks are copied from heartbeats by the panel server
// (node-registry-sync.server.ts); the browser only reads the shared store.

const BOOT_KEY = "grvpn.bench.lastBootAt";
/** Wait for beats/nodes to settle before measuring. */
const START_DELAY_MS = 8_000;
/** Boot timestamps within this window count as the same boot. */
const BOOT_BUCKET_MS = 120_000;
/** A successful benchmark older than this is re-measured. */
const STALE_MS = 24 * 3_600_000;


function readLastBoot(): number {
  try { return Number(localStorage.getItem(BOOT_KEY) || 0); } catch { return 0; }
}
function writeLastBoot(ts: number) {
  try { localStorage.setItem(BOOT_KEY, String(ts)); } catch { /* private mode */ }
}

export function useFleetBootBenchmark() {
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const cancel = { cancelled: false };

    const run = async () => {
      // 1. When did the panel last boot?
      let bootAt = 0;
      try {
        const st = await api.system.status();
        const up = Math.max(0, Number(st?.uptimeSeconds ?? 0));
        bootAt = up ? Date.now() - up * 1000 : 0;
      } catch {
        bootAt = 0;                             // panel API unavailable
      }
      if (cancel.cancelled) return;

      const last = readLastBoot();
      const sameBoot = !!bootAt && !!last && Math.abs(bootAt - last) < BOOT_BUCKET_MS;
      if (bootAt) writeLastBoot(bootAt);        // claim it before running

      // 2. Which nodes need measuring?
      const up = listNodes().filter((r) => r.status !== "disabled" && isNodeUp(liveStatus(r)));
      // On a fresh boot: everything. Otherwise: backfill only nodes that have
      // never produced a successful, recent benchmark — this is what makes
      // remote nodes stuck on "runs automatically…" finally get measured.
      // Backfill only — never re-measure the whole fleet just because the
      // panel restarted. A full-fleet rerun means every node saturates its
      // uplink back to back, heartbeats slip past the offline grace window,
      // and the fleet flickers OFFLINE right after a deploy. Nodes with a
      // fresh, successful benchmark keep it; stale ones are re-measured.
      void sameBoot;
      // Remote nodes are never benchmarked by the panel — they measure
      // themselves after install and report it in the heartbeat. Only the
      // panel's own box is measured here.
      const rows = up.filter((r) => r.id === "local-01" || !!r.isMaster).filter((r) => {
        const b = getBench(r.id).bench;
        return !b || !b.ok || Date.now() - b.measuredAt > STALE_MS;
      });
      if (rows.length === 0) return;


      // Pair each throughput sample with the node's own live CPU/RAM/disk.
      const sysByNodeId: Record<string, SysSample | undefined> = {};
      try {
        const beats = await withMasterBeat(
          await getBeats<{ cpu?: number; ram?: number; disk?: number }>(),
        );
        rows.forEach((r) => {
          const b = beats[r.id];
          if (!b) return;
          sysByNodeId[r.id] = {
            cpu: Math.round(Number(b.cpu ?? 0)),
            ram: Math.round(Number(b.ram ?? 0)),
            disk: Math.round(Number(b.disk ?? 0)),
            measuredAt: Date.now(),
          };
        });
      } catch { /* benchmark still runs without a sys sample */ }
      if (cancel.cancelled) return;

      await benchmarkAllNodes(rows, { bytes: "light", sysByNodeId, signal: cancel });
    };

    const t = window.setTimeout(() => { void run(); }, START_DELAY_MS);
    return () => { cancel.cancelled = true; window.clearTimeout(t); };
  }, []);
}
