import { useEffect, useRef } from "react";
import { subscribeFeed, type QuotaRow, type FeedSnapshot } from "@/lib/node-feed";
import { raiseNodeAlert } from "@/lib/node-alerts-store";

export function useQuotaWatcher(): void {
  const seen = useRef(new Map<string, string>());

  useEffect(() => {
    return subscribeFeed((snap: FeedSnapshot) => {
      const report = snap.quotaReport;
      if (!report?.rows) return;

      for (const row of report.rows as QuotaRow[]) {
        if (row.state === "ok") {
          seen.current.delete(row.user);
          continue;
        }

        if (seen.current.get(row.user) === row.state) continue;
        seen.current.set(row.user, row.state);

        const pct = row.quotaBytes > 0 ? Math.round(row.ratio * 100) : 0;
        raiseNodeAlert({
          id: `quota:${row.user}:${row.state}`,
          nodeId: "",
          severity: row.state === "warning" ? "warning" : "critical",
          label:
            row.state === "expired"
              ? `Subscription expired · ${row.user}`
              : row.state === "exhausted"
                ? `Data quota used up · ${row.user}`
                : `Quota ${pct}% used · ${row.user}`,
          detail:
            row.quotaBytes > 0
              ? `${(row.usedBytes / 1024 ** 3).toFixed(2)} GiB of ${(row.quotaBytes / 1024 ** 3).toFixed(0)} GiB`
              : "No data allowance set",
          at: report.at || Date.now(),
        });
      }
    });
  }, []);
}
