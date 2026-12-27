import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Bell, CheckCheck, ChevronRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { Alert } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

export function alertTone(level: string) {
  if (level === "critical") return { rank: 0, label: "Critical", icon: "🚨", color: "text-destructive" };
  if (level === "warn" || level === "warning") return { rank: 1, label: "Warning", icon: "⚠️", color: "text-warning" };
  return { rank: 2, label: "Info", icon: "ℹ️", color: "text-info" };
}

export function NotificationInbox({ alerts, support, payments, failed, loading, retry }: {
  alerts: Alert[];
  support: number;
  payments: number;
  failed: boolean;
  loading: boolean;
  retry: () => void;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const total = alerts.length + support + payments;
  const urgent = alerts.some(a => a.level === "critical");
  const row = "flex items-center gap-3 px-4 py-3 text-body-sm transition-colors hover:bg-accent/60";
  const sorted = [...alerts].sort((a, b) => alertTone(a.level).rank - alertTone(b.level).rank || Date.parse(b.ts) - Date.parse(a.ts));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={`Notifications, ${total} open`}>
          <Bell />
          {(total > 0 || failed) && <span className={cn("absolute right-1.5 top-1.5 size-2 rounded-full ring-2 ring-sidebar", urgent ? "bg-destructive" : failed ? "bg-warning" : "bg-primary")} />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={12} collisionPadding={12} aria-label="Notifications" className="w-[min(380px,calc(100vw-24px))] overflow-hidden bg-popover p-0">
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <h2 className="text-sm font-semibold">Notifications</h2>
          <span className="mono rounded bg-muted px-1.5 text-xs text-muted-foreground">{total}</span>
          <Button className="ml-auto" size="icon-sm" variant="ghost" disabled={loading} onClick={retry} aria-label="Refresh notifications">
            <RefreshCw className={loading ? "motion-safe:animate-spin" : ""} />
          </Button>
        </div>
        <div className="max-h-[min(55dvh,28rem)] divide-y overflow-y-auto">
          {failed && <p role="status" className="px-4 py-3 text-xs text-warning">Some notifications couldn't refresh. Try again.</p>}
          {!failed && !total && <div className="grid justify-items-center gap-2 py-8 text-sm text-muted-foreground">
            <CheckCheck className="size-5 text-primary" />{loading ? "Checking for updates…" : "You're all caught up"}
          </div>}
          {sorted.slice(0, 5).map(a => {
            const tone = alertTone(a.level);
            return <Link key={a.id} to={a.source === "Certificates" ? "/hosts" : "/alerts"}
              search={a.source === "Certificates" && a.nodeId ? { node: a.nodeId } : {}} onClick={close} className={row}>
              <span aria-hidden>{tone.icon}</span>
              <div className="min-w-0 flex-1">
                <div className={cn("text-xs font-medium", tone.color)}>{tone.label} · {a.source || "System"}</div>
                <p className="mt-0.5 line-clamp-2 break-words">{a.message}</p>
              </div>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </Link>;
          })}
          {payments > 0 && <Link to="/payments" onClick={close} className={row}><span aria-hidden>💳</span>Review {payments} pending payment{payments === 1 ? "" : "s"}<ChevronRight className="ml-auto size-4" /></Link>}
          {support > 0 && <Link to="/support" onClick={close} className={row}><span aria-hidden>💬</span>{support} unread conversation{support === 1 ? "" : "s"}<ChevronRight className="ml-auto size-4" /></Link>}
        </div>
        <Link to="/alerts" onClick={close} className="flex items-center justify-between border-t px-4 py-3 text-xs font-semibold text-primary hover:bg-accent/60">View all alerts <ArrowUpRight className="size-4" /></Link>
      </PopoverContent>
    </Popover>
  );
}
