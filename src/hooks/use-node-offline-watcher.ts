import { useEffect, useRef } from "react";
import { subscribeFeed, type FeedSnapshot } from "@/lib/node-feed";
import { raiseNodeAlert, clearNodeAlertsFor, clearNodeAlert } from "@/lib/node-alerts-store";
import { listNodes, flagFor, OFFLINE_AFTER_MS, type NodeRow } from "@/lib/nodes-store";
import { syncNodesFromBeats } from "@/lib/node-beat-sync";


const GRACE_MS = OFFLINE_AFTER_MS;

export function useNodeOfflineWatcher() {
  const feedUpSince = useRef(0);

  useEffect(() => {
    feedUpSince.current = 0;

    return subscribeFeed((snap: FeedSnapshot) => {
      const now = Date.now();
      const live = snap.beats;
      if (!live) {
        feedUpSince.current = 0;
        return;
      }
      
      if (!feedUpSince.current) feedUpSince.current = now;
      const warmedUp = now - feedUpSince.current >= GRACE_MS;

      // The server writes heartbeat facts into the registry; this only pulls a
      // fresh server copy when the cached one is behind. Alerts below are
      // display-only and never change stored data.
      syncNodesFromBeats(live);

      const rows = listNodes();

      rows.forEach((r: NodeRow) => {
        if (r.isMaster || r.status === "disabled") return;

        const liveSeen = Number(live[r.id]?.lastSeenAt ?? 0);
        const localSeen = Number(r.lastSeenAt ?? 0);
        
        const effective = Math.max(localSeen, liveSeen);
        if (!effective) return;

        const idle = now - effective;
        if (idle < GRACE_MS || !warmedUp) {
          if (!warmedUp) {
            clearNodeAlert(`node:${r.id}:offline`);
          } else {
            if ((r.downServices ?? []).length > 0) {
              raiseNodeAlert({
                id: `node:${r.id}:services`,
                nodeId: r.id,
                severity: "critical",
                label: `${flagFor(r.country)} ${r.id} offline · ${(r.downServices ?? []).join(", ")} stopped`,
                detail: "A core service is stopped — restart it from the node's Services card",
              });
            } else {
              clearNodeAlert(`node:${r.id}:services`);
            }
          }
          
          // If we had an offline alert and we're now under grace, it clears via heartbeat
          // but the actual escalation/probing is now handled by the backend's fleet-sync/heartbeat loop
          // and reflected in the live status we get here.
          if (idle < GRACE_MS) {
            clearNodeAlert(`node:${r.id}:offline`);
          }
          return;
        }

        // If still idle past grace, we show the alert. 
        // The backend handles the actual probing now.
        raiseNodeAlert({
          id: `node:${r.id}:offline`,
          nodeId: r.id,
          severity: "critical",
          label: `${flagFor(r.country)} ${r.id} offline`,
          detail: `No heartbeat for ${Math.round(idle / 1000)}s — check the box at ${r.panelDomain || r.ip}`,
        });
      });

    });
  }, []);
}
