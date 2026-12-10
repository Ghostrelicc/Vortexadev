import { useEffect, useRef } from "react";
import { subscribeFeed, type AutomationEvent, type FeedSnapshot } from "@/lib/node-feed";
import { raiseNodeAlert } from "@/lib/node-alerts-store";

export function useAutomationWatcher(): void {
  const seen = useRef(new Set<string>());

  useEffect(() => {
    return subscribeFeed((snap: FeedSnapshot) => {
      const journal = snap.automationJournal;
      if (!journal?.events) return;

      for (const e of journal.events as AutomationEvent[]) {
        if (seen.current.has(e.id)) continue;
        seen.current.add(e.id);

        const notes = [
          e.applied === "failed" || e.applied === "not-found" ? `apply ${e.applied}` : "",
          e.notified === "failed" ? "Telegram failed" : "",
        ].filter(Boolean);

        raiseNodeAlert({
          id: e.id,
          nodeId: "",
          severity: e.severity === "info" ? "warning" : e.severity,
          label: `${e.label} · ${e.user}`,
          detail: [e.detail, notes.length ? `(${notes.join(", ")})` : ""].filter(Boolean).join(" "),
          at: e.at,
        });
      }

      if (seen.current.size > 500) {
        seen.current = new Set([...seen.current].slice(-250));
      }
    });
  }, []);
}
