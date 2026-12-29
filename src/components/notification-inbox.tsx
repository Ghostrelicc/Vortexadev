import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Bell, CheckCheck, ChevronRight, RefreshCw, X } from "lucide-react";
import { useState } from "react";
import type { Alert } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import {
  alertTone,
  clearInboxEntries,
  dismissInboxEntry,
  inboxTone,
  markInboxEntriesRead,
  openInboxCount,
  useInboxEntries,
  type InboxEntry,
} from "@/lib/notification-store";

function whenLabel(at: number): string {
  const diff = Date.now() - at;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
  return new Date(at).toLocaleDateString();
}

export function NotificationInbox({
  alerts,
  support,
  payments,
  failed,
  loading,
  retry,
}: {
  alerts: Alert[];
  support: number;
  payments: number;
  failed: boolean;
  loading: boolean;
  retry: () => void;
}) {
  const [open, setOpen] = useState(false);
  const entries = useInboxEntries();
  const unreadEntries = openInboxCount(entries);
  const close = () => setOpen(false);
  const toggle = (next: boolean) => {
    setOpen(next);
    // Opening the inbox counts as reading browser-recorded notices.
    if (next) markInboxEntriesRead();
  };
  const total = alerts.length + support + payments + unreadEntries;
  const urgent =
    alerts.some((a) => a.level === "critical") ||
    entries.some((e) => !e.read && e.severity === "critical");
  const row = "flex items-start gap-3 px-4 py-3 text-body-sm transition-colors hover:bg-accent/60";
  const sorted = [...alerts].sort(
    (a, b) =>
      alertTone(a.level).rank - alertTone(b.level).rank || Date.parse(b.ts) - Date.parse(a.ts),
  );
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={`Notifications, ${total} open`}
        >
          <Bell />
          {(total > 0 || failed) && (
            <span
              className={cn(
                "absolute right-1.5 top-1.5 size-2 rounded-full ring-2 ring-sidebar",
                urgent ? "bg-destructive" : failed ? "bg-warning" : "bg-primary",
              )}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={12}
        collisionPadding={12}
        aria-label="Notifications"
        className="w-[min(400px,calc(100vw-24px))] overflow-hidden bg-popover p-0"
      >
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <h2 className="text-sm font-semibold">Notifications</h2>
          <span className="mono rounded bg-muted px-1.5 text-xs text-muted-foreground">
            {total}
          </span>
          {entries.length > 0 && (
            <Button
              className="ml-auto"
              size="sm"
              variant="ghost"
              onClick={() => clearInboxEntries()}
              aria-label="Clear action notices"
            >
              Clear
            </Button>
          )}
          <Button
            className={entries.length > 0 ? "" : "ml-auto"}
            size="icon-sm"
            variant="ghost"
            disabled={loading}
            onClick={retry}
            aria-label="Refresh notifications"
          >
            <RefreshCw className={loading ? "motion-safe:animate-spin" : ""} />
          </Button>
        </div>
        <div className="max-h-[min(60dvh,30rem)] divide-y overflow-y-auto">
          {failed && (
            <p role="status" className="px-4 py-3 text-xs text-warning">
              Some notifications couldn't refresh. Try again.
            </p>
          )}
          {!failed && !total && (
            <div className="grid justify-items-center gap-2 py-8 text-sm text-muted-foreground">
              <CheckCheck className="size-5 text-primary" />
              {loading ? "Checking for updates…" : "You're all caught up"}
            </div>
          )}
          {entries.map((entry) => (
            <InboxRow key={entry.id} entry={entry} rowClass={row} close={close} />
          ))}
          {sorted.slice(0, 5).map((a) => {
            const tone = alertTone(a.level);
            return (
              <Link
                key={a.id}
                to={a.source === "Certificates" ? "/hosts" : "/alerts"}
                search={a.source === "Certificates" && a.nodeId ? { node: a.nodeId } : {}}
                onClick={close}
                className={row}
              >
                <span aria-hidden>{tone.icon}</span>
                <div className="min-w-0 flex-1">
                  <div className={cn("text-xs font-medium", tone.color)}>
                    {tone.label} · {a.source || "System"}
                  </div>
                  <p className="mt-0.5 line-clamp-2 break-words">{a.message}</p>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            );
          })}
          {payments > 0 && (
            <Link to="/payments" onClick={close} className={row}>
              <span aria-hidden>💳</span>
              <span className="flex-1">
                Review {payments} pending payment{payments === 1 ? "" : "s"}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          )}
          {support > 0 && (
            <Link to="/support" onClick={close} className={row}>
              <span aria-hidden>💬</span>
              <span className="flex-1">
                {support} unread conversation{support === 1 ? "" : "s"}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          )}
        </div>
        <Link
          to="/alerts"
          onClick={close}
          className="flex items-center justify-between border-t px-4 py-3 text-xs font-semibold text-primary hover:bg-accent/60"
        >
          View all alerts <ArrowUpRight className="size-4" />
        </Link>
      </PopoverContent>
    </Popover>
  );
}

function InboxRow({
  entry,
  rowClass,
  close,
}: {
  entry: InboxEntry;
  rowClass: string;
  close: () => void;
}) {
  const tone = inboxTone(entry.severity);
  const body = (
    <>
      <span aria-hidden>{tone.icon}</span>
      <div className="min-w-0 flex-1">
        <div className={cn("flex items-center gap-1.5 text-xs font-medium", tone.color)}>
          <span>{tone.label}</span>
          {entry.source && (
            <span className="font-normal text-muted-foreground">· {entry.source}</span>
          )}
          <span className="ml-auto shrink-0 font-normal text-caption text-muted-foreground">
            {whenLabel(entry.at)}
          </span>
        </div>
        <p className="mt-0.5 break-words font-medium text-foreground">{entry.title}</p>
        {entry.detail && (
          <p className="mt-0.5 line-clamp-3 whitespace-pre-line break-words text-xs text-muted-foreground">
            {entry.detail}
          </p>
        )}
      </div>
    </>
  );
  if (entry.href) {
    return (
      <div className="flex items-start">
        <Link
          to={entry.href as never}
          onClick={() => {
            dismissInboxEntry(entry.id);
            close();
          }}
          className={cn(rowClass, "min-w-0 flex-1")}
        >
          {body}
        </Link>
        <button
          type="button"
          aria-label="Dismiss notification"
          className="mr-2 mt-3 rounded p-1 text-muted-foreground/60 hover:bg-muted/50 hover:text-foreground"
          onClick={() => dismissInboxEntry(entry.id)}
        >
          <X className="size-3.5" />
        </button>
      </div>
    );
  }
  return (
    <div className="flex items-start">
      <div className={cn(rowClass, "min-w-0 flex-1")}>{body}</div>
      <button
        type="button"
        aria-label="Dismiss notification"
        className="mr-2 mt-3 rounded p-1 text-muted-foreground/60 hover:bg-muted/50 hover:text-foreground"
        onClick={() => dismissInboxEntry(entry.id)}
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
