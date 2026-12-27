// What the server did to this user, without an admin asking.
//
// The panel process runs policy on a timer (multi-login penalties, quota and
// expiry suspensions, the Telegram notices). This card is the receipt: it
// reads the server's journal and shows only the entries for this user.

import { useQuery } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { getAutomationJournal } from "@/lib/fleet.functions";

const KIND_LABEL: Record<string, string> = {
  "ip-warn": "Multi-login warning",
  "ip-suspend": "Multi-login suspension",
  "quota-warn": "Quota warning",
  "quota-suspend": "Quota suspension",
  "expiry-suspend": "Expiry suspension",
};

function when(at: number): string {
  const mins = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

export function UserAutomationCard({
  usernames,
  title = "Automated actions",
  emptyText = "Nothing enforced for this user. The panel checks every account continuously — even with no admin logged in — and acts on multi-login, quota and expiry by itself.",
}: {
  /** Limit the feed to these accounts; omit to show the whole fleet. */
  usernames?: string[];
  title?: string;
  emptyText?: string;
}) {
  const q = useQuery({
    queryKey: ["automation-journal"],
    queryFn: () => getAutomationJournal(),
    refetchInterval: 30_000,
    retry: 1,
  });
  const set = usernames ? new Set(usernames.filter(Boolean)) : null;
  const rows = (q.data?.events ?? []).filter((e) => !set || set.has(e.user));
  const running = Boolean(q.data?.runningSince);
  const status = q.isPending ? "Loading policy status"
    : q.isError ? "Status unavailable"
    : q.data?.lastError ? "Check failed"
    : running ? "Checking accounts"
    : q.data?.lastRunAt ? "Checked " + when(q.data.lastRunAt)
    : "First check pending";

  return (
    <section className="rounded-2xl border border-border/60 bg-card/60 p-4">
      <header className="mb-3 flex items-center gap-2">
        <ShieldAlert className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">{title}</h3>
        <span className="ml-auto text-caption text-muted-foreground">
          {status}
        </span>
      </header>
      {q.data?.lastError ? (
        <p className="mb-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-caption text-destructive">
          Last pass failed: {q.data.lastError}
        </p>
      ) : null}
      {q.isError ? (
        <button type="button" className="text-xs text-primary underline" onClick={() => void q.refetch()}>
          Retry loading policy status
        </button>
      ) : rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {q.data?.lastRunAt ? emptyText : "Actions appear here after a completed check."}
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((e) => (
            <li
              key={e.id}
              className={`rounded-xl border px-3 py-2 text-xs ${
                e.severity === "critical"
                  ? "border-destructive/30 bg-destructive/10"
                  : "border-warning/30 bg-warning/10"
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <b>{KIND_LABEL[e.kind] ?? e.kind}</b>
                <span className="text-muted-foreground">{e.user}</span>
                <span className="ml-auto text-caption text-muted-foreground">{when(e.at)}</span>
              </div>
              <div className="mt-1 text-caption text-muted-foreground">
                {e.detail} · action {e.applied} · Telegram {e.notified}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
