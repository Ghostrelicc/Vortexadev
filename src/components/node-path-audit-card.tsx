import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Route, RefreshCw, CheckCircle2, AlertTriangle, Wrench } from "lucide-react";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";
import type { NodeRow } from "@/lib/nodes-store";
import { runNodePathAudit, healNodePaths, type PathAudit } from "@/lib/node-path-audit";
import { toast } from "@/lib/toast";
import { CLIENT_PATH_TABLE } from "@/lib/client-paths";

/**
 * Shows whether this node actually serves every path the panel can put in a
 * client profile. A path that falls through to nginx/CDN is what a customer
 * experiences as "unexpected response version. Expecting 0 but actually 111".
 */
export function NodePathAuditCard({ row }: { row: NodeRow }) {
  const [audit, setAudit] = useState<PathAudit | null>(null);
  const [busy, setBusy] = useState(false);
  const [healing, setHealing] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      setAudit(await runNodePathAudit(row));
    } finally {
      setBusy(false);
    }
  };

  // Re-render this node's managed nginx/Xray config so it serves exactly the
  // same path table as the panel and the local node.
  const heal = async () => {
    setHealing(true);
    try {
      const res = await healNodePaths(row);
      if (res.ok || res.healed) toast.success(res.detail, { important: true });
      else toast.error(res.detail);
      setAudit(await runNodePathAudit(row));
    } finally {
      setHealing(false);
    }
  };

  const bad = (audit?.paths ?? []).filter((p) => p.status !== "ok");
  const structural = bad.some((p) => ["missing", "unmapped", "down"].includes(p.status));

  return (
    <Card className="overflow-hidden">
      <CardHeaderRow
        icon={Route}
        title="Client paths"
        subtitle={
          <span className="text-micro font-medium text-muted-foreground">
            {CLIENT_PATH_TABLE.length} defined · ws · httpupgrade · xhttp modes
          </span>
        }
        meta={
          <>
            {audit && !audit.error && (
              <Badge
                variant="outline"
                className={
                  audit.ok
                    ? "border-emerald-500/30 text-emerald-400"
                    : "border-amber-500/30 text-amber-400"
                }
              >
                {audit.ok ? "all resolve" : `${audit.failed} failing`}
              </Badge>
            )}
            {structural && (
              <Button size="sm" variant="secondary" onClick={heal} disabled={healing || busy}>
                <Wrench className={healing ? "mr-1.5 h-3.5 w-3.5 animate-spin" : "mr-1.5 h-3.5 w-3.5"} />
                {healing ? "Repairing…" : "Match panel paths"}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={run} disabled={busy || healing}>
              <RefreshCw className={busy ? "mr-1.5 h-3.5 w-3.5 animate-spin" : "mr-1.5 h-3.5 w-3.5"} />
              {busy ? "Checking…" : "Run audit"}
            </Button>
          </>
        }
      />

      <div className="p-4">
        {!audit ? (
          <EmptyState
            inset
            icon={Route}
            title="Paths not checked yet"
            description="Verify that every generated client path reaches its Xray inbound on this node."
          />
        ) : audit.error ? (
          <EmptyState inset icon={AlertTriangle} title="Audit unavailable" description={audit.error} />
        ) : audit.ok ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            All {audit.total} paths resolve for <span className="font-mono">{audit.host}</span>.
          </div>
        ) : (
          <div className="space-y-2">
            {bad.map((p) => (
              <div
                key={p.path}
                className="flex items-start justify-between gap-3 rounded-md border border-amber-500/20 bg-amber-500/5 px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="font-mono text-xs text-foreground">{p.path}</div>
                  <div className="text-micro text-muted-foreground">
                    {p.transport}
                    {p.mode ? ` / ${p.mode}` : ""} · {p.protocol} · {p.detail}
                  </div>
                </div>
                <Badge variant="outline" className="shrink-0 border-amber-500/30 text-micro capitalize text-amber-400">
                  {p.status}
                </Badge>
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
