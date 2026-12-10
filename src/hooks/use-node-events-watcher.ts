import { useEffect, useRef } from "react";
import { subscribeFeed, type NodeEventRaw, type FeedSnapshot } from "@/lib/node-feed";
import { raiseNodeAlert } from "@/lib/node-alerts-store";
import { listNodes, cityLabel, flagFor } from "@/lib/nodes-store";

const SEEN_KEY = "grvpn.nodes.events.seen.v1";
const MAX_AGE_MS = 30 * 60_000;

type Shape = { label: string; severity: "warning" | "critical"; alert: boolean };

const KINDS: Record<string, Shape> = {
  "service.down": { label: "Service down", severity: "critical", alert: true },
  "service.up": { label: "Service recovered", severity: "warning", alert: false },
  "user.expired": { label: "Account expired", severity: "warning", alert: false },
  "user.quota": { label: "Quota exhausted", severity: "warning", alert: false },
  "user.daily-quota": { label: "Daily quota hit", severity: "warning", alert: false },
  "user.removed": { label: "Account removed", severity: "warning", alert: false },
  "disk.pressure": { label: "Disk pressure", severity: "critical", alert: true },
  "node.online": { label: "Node connected", severity: "warning", alert: false },
};

function describe(e: NodeEventRaw): Shape {
  return KINDS[e.kind] ?? { label: e.kind, severity: "warning", alert: false };
}

function readSeen(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) || "[]");
    return new Set(Array.isArray(raw) ? (raw as string[]) : []);
  } catch {
    return new Set();
  }
}

function writeSeen(seen: Set<string>) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-400)));
  } catch { /* private mode */ }
}

export function useNodeEventsWatcher() {
  const isSyncing = useRef(false);

  useEffect(() => {
    return subscribeFeed(async (snap: FeedSnapshot) => {
      const events = snap.events as NodeEventRaw[];
      if (!events?.length || isSyncing.current) return;

      const seen = readSeen();
      const fresh = events.filter((e) => e.id && !seen.has(e.id) && Date.now() - e.ts < MAX_AGE_MS);
      if (!fresh.length) return;

      isSyncing.current = true;
      try {
        const nodes = listNodes();
        const nameOf = (id: string) => {
          const n = nodes.find((r) => r.id === id);
          return n ? `${flagFor(n.country)} ${cityLabel(n.city, n.seq)}` : id;
        };

        for (const e of fresh) {
          const shape = describe(e);
          const detail = [e.reason, e.service, e.user].filter(Boolean).join(" · ");
          
          if (shape.alert) {
            raiseNodeAlert({
              id: `event:${e.nodeId}:${e.kind}:${e.service ?? e.user ?? ""}`,
              nodeId: e.nodeId,
              severity: shape.severity,
              label: `${shape.label} — ${nameOf(e.nodeId)}`,
              detail: detail || shape.label,
              at: e.ts,
            });
          }
          seen.add(e.id);
        }
        writeSeen(seen);

        // Telegram is sent by the panel server (node-events-forward.server.ts).
      } finally {
        isSyncing.current = false;
      }
    });
  }, []);
}
