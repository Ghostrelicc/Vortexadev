import { alertTone } from "@/components/notification-inbox";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { CheckCheck, CheckCircle2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { PageBody, PageHeader } from "@/components/patterns/page";

export const Route = createFileRoute("/_authed/alerts")({
  head: () => ({ meta: [
    { title: "Alerts — ReignovaX VPN" },
    { name: "description", content: "Review and acknowledge ReignovaX VPN fleet alerts." },
    { property: "og:title", content: "Alerts — ReignovaX VPN" },
    { property: "og:description", content: "Review and acknowledge ReignovaX VPN fleet alerts." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: AlertsPage,
});

type Filter = "open" | "all" | "critical" | "warn" | "info";

function AlertsPage() {
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["alerts"], queryFn: () => api.alerts.list(), staleTime: 30_000, placeholderData: (p) => p,
  });
  const [filter, setFilter] = useState<Filter>("open");
  const [q, setQ] = useState("");

  const done = () => qc.invalidateQueries({ queryKey: ["alerts"] });
  const ack = useMutation({
    mutationFn: (id: string) => api.alerts.ack(id),
    onSuccess: () => { done(); toast.success("Acknowledged"); },
    onError: (e: Error) => toast.error(e.message || "Could not acknowledge"),
  });
  const ackAll = useMutation({
    mutationFn: () => api.alerts.ackAll(),
    onSuccess: () => { done(); toast.success("All alerts acknowledged"); },
    onError: (e: Error) => toast.error(e.message || "Could not acknowledge"),
  });

  const all = data ?? [];
  const counts = {
    open: all.filter((a) => !a.acknowledged).length,
    all: all.length,
    critical: all.filter((a) => a.level === "critical").length,
    warn: all.filter((a) => alertTone(a.level).rank === 1).length,
    info: all.filter((a) => alertTone(a.level).rank === 2).length,
  };
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all
      .filter((a) =>
        filter === "all" ? true :
        filter === "open" ? !a.acknowledged :
        filter === "info" ? alertTone(a.level).rank === 2 :
        filter === "warn" ? alertTone(a.level).rank === 1 : a.level === filter)
      .filter((a) => !needle || `${a.message} ${a.source}`.toLowerCase().includes(needle))
      .sort((a, b) => (filter === "open" ? alertTone(a.level).rank - alertTone(b.level).rank : 0) || +new Date(b.ts) - +new Date(a.ts));
  }, [all, filter, q]);

  return (
    <PageBody>
      <PageHeader eyebrow={counts.open + " open · " + counts.all + " total"} title="Alerts" actions={
        <Button size="sm" variant="outline" className="h-8 gap-1.5" disabled={counts.open === 0 || ackAll.isPending || ack.isPending}
          onClick={() => ackAll.mutate()}>
          <CheckCheck className="h-3.5 w-3.5" /> Acknowledge all
        </Button>
      } />

      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <TabsList className="flex h-auto flex-wrap">
            {(["open", "all", "critical", "warn", "info"] as Filter[]).map((f) => (
              <TabsTrigger key={f} value={f} aria-label={`${f === "warn" ? "Warning" : f}: ${counts[f]} ${f === "open" ? "unacknowledged" : "total"} alerts`} className="gap-1.5 px-2.5 text-xs capitalize">
                {f === "warn" ? "Warning" : f}
                <span className="mono text-[10px] text-muted-foreground">{counts[f]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search alerts" className="h-8 pl-8 text-xs" aria-label="Search alerts" />
        </div>
      </div>

      <section className="panel overflow-hidden">
        {isError ? (
          <div className="p-8 text-center text-sm">
            <p className="text-muted-foreground">Couldn't load alerts.</p>
            <Button size="sm" variant="outline" className="mt-3" onClick={() => refetch()}>Try again</Button>
          </div>
        ) : isLoading && !data ? (
          <div className="space-y-2 p-4">{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-md bg-muted" />)}</div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-2 p-10 text-center">
            <CheckCircle2 className="h-6 w-6 text-success" />
            <p className="text-sm font-medium">{q.trim() ? "No matching alerts" : filter === "open" ? "Nothing needs attention" : "No alerts"}</p>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((a) => {
              const tone = alertTone(a.level);
              return (
                <li key={a.id} className={cn("flex flex-wrap items-start gap-3 px-4 py-5", a.acknowledged && "opacity-60")}>
                  <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted">{tone.icon}</span>
                  <div className="min-w-0 basis-52 grow">
                    <p className={cn("mb-1 text-xs font-semibold", tone.color)}>{tone.label} · {a.source || "System"}</p>
                    <p className="break-words text-sm">{a.message}</p>
                    <div className="mono mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
                      <span>{new Date(a.ts).toLocaleString()}</span>
                      {a.nodeId && a.source === "Certificates" && <Link className="underline" to="/hosts" search={{ node: a.nodeId }}>View certificates</Link>}
                    </div>
                  </div>
                  {a.acknowledged ? (
                    <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"><CheckCircle2 className="h-3.5 w-3.5" />Done</span>
                  ) : (
                    <Button size="sm" variant="outline" className="ml-auto shrink-0 text-xs" disabled={ack.isPending || ackAll.isPending}
                      onClick={() => ack.mutate(a.id)}>Acknowledge</Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </PageBody>
  );
}
