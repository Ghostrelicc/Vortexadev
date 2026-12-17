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
import { api } from "@/lib/api";
import {
  compareXrayVersions, normalizeXrayVersion, sortXrayVersions, xrayInstallDirection,
} from "@/lib/xray-version";

/** Fallback list when the node can't reach the GitHub release API. */
const FALLBACK = ["26.3.27", "25.12.31", "25.9.11", "25.6.8", "25.3.6", "24.12.31", "24.11.30", "1.8.24"];

function usableVersion(raw: unknown): string {
  const v = normalizeXrayVersion(raw);
  return /^\d/.test(v) ? v : "";
}

/**
 * Per-node Xray-core version pin. Every node keeps its own build — upgrade one
 * node to test a release, roll another back if a build misbehaves. The agent
 * runs the official installer for the chosen tag and restarts Xray; the master
 * uses the panel's own /xray/upgrade path (config untouched, rollback on fail).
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
    if (row.isMaster) {
      try {
        const res = await api.xray.versions(notify);
        const cur = usableVersion(res?.current);
        setCurrent(cur);
        const avail = Array.isArray(res?.available) ? (res.available as string[]) : [];
        setReleases(avail.length ? sortXrayVersions(avail) : FALLBACK);
        setDetail(cur ? "ok · panel master" : "master Xray version unknown");
        if (notify) toast.success(`${row.id} runs Xray ${cur || "unknown"}`);
      } catch (e) {
        setDetail((e as Error).message || "network error");
        if (notify) toast.error((e as Error).message || "failed to read master Xray version");
      }
      setLoading(false);
      return;
    }
    const res = await fetchNodeXrayVersion(row);
    setLoading(false);
    setDetail(res.detail);
    if (res.ok) {
      setCurrent(usableVersion(res.version));
      setReleases(res.releases.length ? sortXrayVersions(res.releases) : FALLBACK);
      if (notify) toast.success(`${row.id} runs Xray ${res.version || "unknown"}`);
    } else if (notify) {
      toast.error(res.detail);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id]);

  const chosen = normalizeXrayVersion(custom.trim() || target);
  const direction = xrayInstallDirection(chosen, current);

  const apply = async () => {
    if (!chosen) { toast.error("Pick a version first"); return; }
    setBusy(true);
    setLog("");
    if (row.isMaster) {
      try {
        const res = (await api.xray.upgrade(chosen)) as {
          before?: string;
          after?: string;
          version?: string;
          log?: string;
        } | null;
        const after = usableVersion(res?.after ?? res?.version) || chosen;
        setCurrent(after);
        setCustom("");
        setDetail(`Xray ${res?.before ? `${normalizeXrayVersion(res.before)} → ` : ""}${after}`);
        setLog(String(res?.log ?? ""));
        toast.success(`${row.id}: Xray ${after}`);
      } catch (e) {
        const msg = (e as Error).message || "upgrade failed";
        setDetail(msg);
        toast.error(`${row.id}: ${msg}`);
      }
      setBusy(false);
      return;
    }
    const res = await installNodeXrayVersion(row, chosen);
    setBusy(false);
    setDetail(res.detail);
    setLog(res.log);
    if (res.ok) {
      setCurrent(usableVersion(res.after));
      setCustom("");
      toast.success(`${row.id}: ${res.detail}`);
    } else {
      toast.error(`${row.id}: ${res.detail}`);
    }
  };

  const options = sortXrayVersions([
    ...(releases.length ? releases : FALLBACK),
    ...(current ? [current] : []),
  ]);

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2">
        <Package className="h-4 w-4 text-primary" />
        <h2 className="font-display text-sm font-semibold tracking-tight text-foreground">Xray-core version</h2>
        {current && <Badge className="mono text-xs">running v{current}</Badge>}
        {row.isMaster && <Badge variant="outline" className="text-xs">panel master</Badge>}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
        Changing the version briefly disconnects active sessions. A build that fails validation or
        does not restart is rolled back automatically.
      </p>

      <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <Select value={target} onValueChange={(v) => { setTarget(v); setCustom(""); }}>
          <SelectTrigger className="mono text-xs">
            <SelectValue placeholder={loading ? "loading releases…" : "Select a release"} />
          </SelectTrigger>
          <SelectContent className="max-h-72">
            {options.map((v) => (
              <SelectItem key={v} value={v} className="mono text-xs">
                v{v}
                {v === current ? " · installed" : compareXrayVersions(v, current || "0") > 0 ? " · newer" : " · older"}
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
    </Card>
  );
}
