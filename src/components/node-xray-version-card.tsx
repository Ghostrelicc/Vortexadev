import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { ArrowDownUp, RefreshCw, Package, Download } from "lucide-react";
import {
  fetchNodeXrayVersion, installNodeXrayVersion, type NodeRow,
} from "@/lib/nodes-store";

/** Fallback list when the node can't reach the GitHub release API. */
const FALLBACK = ["26.3.27", "25.12.31", "25.9.11", "25.6.8", "25.3.6", "24.12.31", "24.11.30", "1.8.24"];

function cmpVer(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

/**
 * Per-node Xray-core version pin. Every node keeps its own build — upgrade one
 * node to test a release, roll another back if a build misbehaves. The agent
 * runs the official installer for the chosen tag and restarts Xray.
 */
export function NodeXrayVersionCard({ row }: { row: NodeRow }) {
  const [current, setCurrent] = useState("");
  const [releases, setReleases] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [custom, setCustom] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState("");
  const [log, setLog] = useState("");

  const load = async (notify = false) => {
    setLoading(true);
    const res = await fetchNodeXrayVersion(row);
    setLoading(false);
    setDetail(res.detail);
    if (res.ok) {
      setCurrent(res.version);
      setReleases(res.releases.length ? res.releases : FALLBACK);
      if (notify) toast.success(`${row.id} runs Xray ${res.version || "unknown"}`);
    } else if (notify) {
      toast.error(res.detail);
    }
  };

  useEffect(() => {
    if (!row.isMaster) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id]);

  const chosen = (custom.trim() || target).replace(/^v/i, "");
  const direction = chosen && current
    ? (cmpVer(chosen, current) > 0 ? "upgrade" : cmpVer(chosen, current) < 0 ? "downgrade" : "reinstall")
    : "install";

  const apply = async () => {
    if (!chosen) { toast.error("Pick a version first"); return; }
    setBusy(true);
    setLog("");
    const res = await installNodeXrayVersion(row, chosen);
    setBusy(false);
    setDetail(res.detail);
    setLog(res.log);
    if (res.ok) {
      setCurrent(res.after);
      setCustom("");
      toast.success(`${row.id}: ${res.detail}`);
    } else {
      toast.error(`${row.id}: ${res.detail}`);
    }
  };

  const options = [...new Set([...(releases.length ? releases : FALLBACK), ...(current ? [current] : [])])]
    .sort((a, b) => cmpVer(b, a));

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2">
        <Package className="h-4 w-4 text-primary" />
        <h2 className="font-display text-sm font-semibold tracking-tight text-foreground">Xray-core version</h2>
        {current && <Badge className="mono text-xs">running v{current}</Badge>}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
        Changing the version briefly disconnects active sessions.
      </p>

      {row.isMaster ? (
        <p className="mt-3 text-xs text-muted-foreground">
          The master's Xray is managed by the panel installer, not from here.
        </p>
      ) : (
        <>
          <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Select value={target} onValueChange={(v) => { setTarget(v); setCustom(""); }}>
              <SelectTrigger className="mono text-xs">
                <SelectValue placeholder={loading ? "loading releases…" : "Select a release"} />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {options.map((v) => (
                  <SelectItem key={v} value={v} className="mono text-xs">
                    v{v}
                    {v === current ? " · installed" : cmpVer(v, current || "0") > 0 ? " · newer" : " · older"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="or type a tag, e.g. 25.6.8"
              className="mono text-xs"
            />
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={loading || busy} onClick={() => load(true)}>
                <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                Refresh
              </Button>
              <Button size="sm" disabled={busy || !chosen} onClick={apply}>
                {direction === "downgrade"
                  ? <ArrowDownUp className="mr-1.5 h-3.5 w-3.5" />
                  : <Download className={`mr-1.5 h-3.5 w-3.5 ${busy ? "animate-pulse" : ""}`} />}
                {busy ? "Installing…" : direction === "downgrade" ? "Downgrade" : direction === "reinstall" ? "Reinstall" : "Upgrade"}
              </Button>
            </div>
          </div>

          {chosen && current && direction !== "install" && (
            <p className="mono mt-2 text-xs text-muted-foreground">
              v{current} → v{chosen} ({direction})
            </p>
          )}
          {detail && <p className="mt-2 text-xs text-muted-foreground">{detail}</p>}
          {log && (
            <pre className="mono mt-3 max-h-48 overflow-auto rounded-lg border border-border/60 bg-background/60 p-3 text-xs whitespace-pre-wrap">
              {log}
            </pre>
          )}
        </>
      )}
    </Card>
  );
}
