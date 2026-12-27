import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Circle, Loader2, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type InstallStatus = "pending" | "installing" | "success" | "failed";

export type InstallProgress = {
  status: InstallStatus;
  step: number;
  total: number;
  label?: string;
  error?: string;
  startedAt?: number;
  updatedAt?: number;
  steps: { num: number; label: string; state: "active" | "done" | "failed"; startedAt?: number; endedAt?: number }[];
  log: { at: number; text: string }[];
};

export async function fetchInstallProgress(nodeId: string): Promise<InstallProgress> {
  const r = await fetch(`/api/nodes/${encodeURIComponent(nodeId)}/install-progress`, { credentials: "include" });
  if (!r.ok) throw new Error(`install progress ${r.status}`);
  const j = (await r.json()) as Partial<InstallProgress>;
  return {
    status: (j.status as InstallStatus) ?? "pending",
    step: j.step ?? 0,
    total: j.total ?? 0,
    label: j.label,
    error: j.error,
    startedAt: j.startedAt,
    updatedAt: j.updatedAt,
    steps: j.steps ?? [],
    log: j.log ?? [],
  };
}

export function useInstallProgress(nodeId: string) {
  return useQuery({
    queryKey: ["install-progress", nodeId],
    queryFn: () => fetchInstallProgress(nodeId),
    enabled: !!nodeId,
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === "success" || s === "failed" ? 10_000 : 1_500;
    },
    refetchIntervalInBackground: true,
    retry: true,
  });
}

const STATUS_META: Record<InstallStatus, { label: string; variant: "secondary" | "default" | "destructive" | "outline" }> = {
  pending: { label: "Pending", variant: "outline" },
  installing: { label: "Installing", variant: "default" },
  success: { label: "Success", variant: "secondary" },
  failed: { label: "Failed", variant: "destructive" },
};

export function InstallStatusBadge({ status }: { status: InstallStatus }) {
  const m = STATUS_META[status];
  return (
    <Badge variant={m.variant} className="gap-1">
      {status === "installing" && <Loader2 className="h-3 w-3 animate-spin" />}
      {status === "success" && <CheckCircle2 className="h-3 w-3" />}
      {status === "failed" && <XCircle className="h-3 w-3" />}
      {m.label}
    </Badge>
  );
}

export function NodeInstallFeed({ nodeId, nodeReady }: { nodeId: string; nodeReady?: boolean }) {
  const { data, isError } = useInstallProgress(nodeId);
  const logRef = useRef<HTMLDivElement>(null);
  const raw = data?.status ?? "pending";
  const status: InstallStatus = raw === "pending" && nodeReady ? "success" : raw;
  const total = Math.max(data?.total ?? 0, data?.steps.length ?? 0);
  const done = status === "success" ? total : (data?.steps.filter((s) => s.state === "done").length ?? 0);
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : status === "success" ? 100 : 0;

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [data?.log.length]);

  return (
    <div className="section-frame">
      <div className="section-frame-head flex items-center justify-between gap-2 px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="font-display text-body-sm font-semibold">Installer</span>
          <InstallStatusBadge status={status} />
        </div>
        <span className="mono text-xs tabular-nums text-muted-foreground">
          {total ? `step ${Math.min(data?.step ?? 0, total)}/${total} · ${pct}%` : status === "pending" ? "waiting for the installer to start" : `${pct}%`}
        </span>
      </div>
      <div className="space-y-3 p-4">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full transition-all duration-500",
              status === "failed" ? "bg-destructive" : status === "success" ? "bg-success" : "bg-primary",
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
        {status === "failed" && data?.error && <p className="text-xs text-destructive">{data.error}</p>}
        {isError && <p className="text-xs text-warning">Can't reach the panel for install updates, retrying…</p>}
        {data && data.steps.length > 0 && (
          <ol className="space-y-1.5">
            {data.steps.map((s) => (
              <li key={s.num} className="flex items-center gap-2 text-xs">
                {s.state === "done" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
                ) : s.state === "failed" ? (
                  <XCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
                ) : status === "installing" ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                ) : (
                  <Circle className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className={cn(s.state === "active" ? "font-medium text-foreground" : "text-muted-foreground")}>
                  {s.label}
                </span>
                {s.startedAt && s.endedAt && (
                  <span className="mono ml-auto text-caption text-muted-foreground">
                    {Math.max(0, Math.round((s.endedAt - s.startedAt) / 1000))}s
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
        <div
          ref={logRef}
          className="mono max-h-48 overflow-auto rounded-md border border-border bg-muted/30 p-2 text-caption leading-relaxed"
        >
          {data?.log.length ? (
            data.log.map((l, i) => (
              <div key={`${l.at}-${i}`} className="whitespace-pre-wrap break-all text-muted-foreground">
                {l.text}
              </div>
            ))
          ) : (
            <div className="text-muted-foreground">Live installer output appears here once the command runs on the node.</div>
          )}
        </div>
      </div>
    </div>
  );
}
