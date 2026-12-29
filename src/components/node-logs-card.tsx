import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollText, RefreshCw, Trash2, ShieldCheck, AlertTriangle, KeyRound } from "lucide-react";
import { toast } from "@/lib/toast";
import { fetchNodeLogs, type NodeRow } from "@/lib/nodes-store";
import { getBeats } from "@/lib/node-feed";
import { useQuery } from "@tanstack/react-query";
import { jitter } from "@/lib/panel-queries";

const UNITS = [
  { id: "xray", label: "Xray" },
  { id: "zivpn", label: "ZIVPN" },
  { id: "ssh", label: "SSH" },
  { id: "nginx", label: "nginx" },
  { id: "autoscript-node", label: "Agent" },
  { id: "certificate", label: "Certificate" },
] as const;

/** Live journal viewer for a node's VPN stack. Pulls journalctl tails plus the
 * acme.sh certificate log straight from the agent over the pinned RPC channel,
 * so an operator never needs an SSH session to debug a node. */
export function NodeLogsCard({ row }: { row: NodeRow }) {
  const [unit, setUnit] = useState<string>("xray");
  const [logs, setLogs] = useState<Record<string, string>>({});
  const [pushedAt, setPushedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState("");
  const [ok, setOk] = useState<boolean | null>(null);
  const [repinBusy, setRepinBusy] = useState(false);

  // The parent node page re-renders every few seconds with a fresh `row`
  // object. Keying the loader on the row IDENTITY made this card re-mount its
  // whole state (tabs, scroll, body) on every tick. Key it on `row.id` only and
  // read the latest row from a ref, so refreshes patch the log text in place.
  const rowRef = useRef(row);
  rowRef.current = row;

  const unitRef = useRef(unit);
  unitRef.current = unit;

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      // Only tail the unit on screen. Asking for the whole stack in one RPC is
      // what pushed slow nodes past the deadline ("TimeoutError: timed out").
      const active = unitRef.current;
      const units = active && active !== "certificate" ? [active] : undefined;
      const r = await fetchNodeLogs(rowRef.current, { lines: 80, units });

      const beat = (await getBeats())[rowRef.current.id];
      const pushed = beat?.logs as Record<string, string> | undefined;
      // Live pinned pull wins; otherwise show whatever the node pushed on its
      // last connect beat so the card is never empty during a pin mismatch.
      const applyLogs = (next: Record<string, string>) => {
        setLogs((prev) => {
          // Only swap state when text actually changed — identical content must
          // not re-render (and reset the scroll position) mid-read.
          const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
          let changed = false;
          const merged: Record<string, string> = { ...prev };
          for (const k of keys) {
            const v = next[k];
            if (v === undefined || v === "") continue;
            if (prev[k] !== v) {
              merged[k] = v;
              changed = true;
            }
          }
          return changed ? merged : prev;
        });
      };
      if (r.ok && Object.keys(r.logs).length) {
        applyLogs(r.logs);
        setPushedAt(null);
      } else if (pushed && Object.keys(pushed).length) {
        applyLogs(pushed);
        setPushedAt((p) => p ?? (Number(beat?.lastSeenAt) || Date.now()));
      } else {
        applyLogs(r.logs);
      }
      setDetail((d) => (d === r.detail ? d : r.detail));
      setOk((o) => (o === r.ok ? o : r.ok));
      if (!silent) setLoading(false);
    },
    [row.id],
  );

  // Paint whatever the node pushed at connect time immediately, then refresh.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const beat = (await getBeats())[row.id];
      const pushed = beat?.logs as Record<string, string> | undefined;
      if (alive && pushed && Object.keys(pushed).length) {
        setLogs((p) => (Object.keys(p).length ? p : pushed));
        setPushedAt((p) => p ?? (Number(beat?.lastSeenAt) || Date.now()));
      }
    })();
    return () => {
      alive = false;
    };
  }, [row.id]);

  useEffect(() => {
    void load();
  }, [load, unit]);

  // Silent tail refresh through Query instead of a bespoke setInterval: the
  // key is per node + unit, so two viewers of the same journal share one RPC,
  // and the poll stops the moment the card unmounts (a raw interval kept the
  // request in flight through navigation).
  useQuery({
    queryKey: ["node-logs-tail", row.id, unit],
    queryFn: async () => {
      await load(true);
      return Date.now();
    },
    refetchInterval: jitter(10_000),
    staleTime: 5_000,
    // The first paint is handled by the effect above; don't double-fire it.
    refetchOnMount: false,
  });

  const isFingerprintMismatch = useMemo(
    () => /fingerprint mismatch|not paired/i.test(detail || ""),
    [detail],
  );

  const forceRepin = useCallback(async () => {
    setRepinBusy(true);
    try {
      const r = await fetch(`/api/nodes/${encodeURIComponent(row.id)}/force-repin`, {
        method: "POST",
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j?.ok) {
        toast.success(
          j.unchanged
            ? "The agent still reports the current certificate. Cleared cached copies."
            : j?.fingerprint
              ? `Re-pinned to ${String(j.fingerprint).slice(0, 12)}…`
              : "Pin cleared — refreshing on next signed heartbeat",
          { important: true },
        );
        // Give the next heartbeat a moment to arrive, then re-pull.
        setTimeout(() => {
          void load();
        }, 1500);
      } else {
        toast.error(j?.error || `Force re-pin failed (HTTP ${r.status})`);
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRepinBusy(false);
    }
  }, [row.id, load]);

  const showingPushed = pushedAt !== null;
  const body = logs[unit] || (ok === false ? "" : "no entries");
  const pushedAge = pushedAt ? Math.max(0, Math.round((Date.now() - pushedAt) / 60000)) : 0;

  return (
    <Card className="relative overflow-hidden p-5">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-primary/40" />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-lg">
            <ScrollText className="h-4 w-4 text-primary" /> Service logs
          </h2>
          <p className="mt-0.5 text-caption text-muted-foreground">
            {row.id} · SSH · Xray · ZIVPN · nginx · TLS issuance
          </p>
        </div>
        <div className="flex items-center gap-2">
          {ok === true && (
            <Badge variant="outline" className="gap-1 border-success/40 text-success">
              <ShieldCheck className="h-3 w-3" /> Live
            </Badge>
          )}
          {ok === false && showingPushed && (
            <Badge variant="outline" className="gap-1 border-primary/40 text-primary">
              <ScrollText className="h-3 w-3" /> Updated {pushedAge}m ago
            </Badge>
          )}
          {ok === false && !showingPushed && (
            <Badge variant="outline" className="gap-1 border-warning/40 text-warning">
              <AlertTriangle className="h-3 w-3" /> {detail || "unreachable"}
            </Badge>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => void load()}
            disabled={loading}
            className="gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5"
            onClick={() => {
              setLogs((p) => ({ ...p, [unit]: "" }));
              toast.success("View cleared", { important: true });
            }}
          >
            <Trash2 className="h-3.5 w-3.5" /> Clear view
          </Button>
        </div>
      </div>

      {ok === false && isFingerprintMismatch && (
        <div className="mt-4 flex flex-wrap items-start justify-between gap-3 rounded-md border border-warning/40 bg-warning/10 p-3">
          <div className="flex items-start gap-2 text-xs text-warning">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">TLS fingerprint changed on this node</div>
              <div className="mt-0.5 opacity-80">
                Logs are paused. Verify the certificate change before choosing <b>Force re-pin</b>.
              </div>
            </div>
          </div>
          <Button
            size="sm"
            variant="destructive"
            className="gap-1.5"
            disabled={repinBusy}
            onClick={() => void forceRepin()}
          >
            <KeyRound className={`h-3.5 w-3.5 ${repinBusy ? "animate-spin" : ""}`} /> Force re-pin
          </Button>
        </div>
      )}

      <Tabs value={unit} onValueChange={setUnit} className="mt-4">
        <TabsList className="flex-wrap">
          {UNITS.map((u) => (
            <TabsTrigger key={u.id} value={u.id}>
              {u.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <pre className="mono mt-3 max-h-[340px] overflow-auto whitespace-pre-wrap break-all rounded-md border border-border/60 bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground">
        {body || (loading ? "Loading…" : "No logs")}
      </pre>
    </Card>
  );
}
