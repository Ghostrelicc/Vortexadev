import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, Suspense, lazy } from "react";

import { CountryFlag } from "@/components/ui/country-flag";
import { Activity, Server, X, Users, ArrowDown, ArrowUp } from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import { Card } from "@/components/ui/card";
import { Badge, StatusChip } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { api, formatBytes, PROTOCOL_LABELS, type LiveConnection } from "@/lib/api";
const SpeedHistoryCard = lazy(() =>
  import("@/components/speed-history-card").then((m) => ({ default: m.SpeedHistoryCard })),
);
import { freshConnections, useFleetSessions, type NodeSessionRow } from "@/lib/node-sessions-store";
import { countryName, flagFor, listNodes, nodeForKey, type NodeRow } from "@/lib/nodes-store";
import { toast } from "sonner";
import { SmoothBytes, SmoothText } from "@/components/smooth-value";
import { StatCard, StatValue } from "@/components/patterns/stat-card";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { PageBody, PageHeader, SectionRule, GRID_3 } from "@/components/patterns/page";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/connections")({
  head: () => ({ meta: [
{ title: "Live connections — ReignovaX VPN" },
{ name: "description", content: "Monitor active VPN connections in ReignovaX VPN." },
{ property: "og:title", content: "Live connections — ReignovaX VPN" },
{ property: "og:description", content: "Monitor active VPN connections in ReignovaX VPN." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: LivePage,
});

function LivePage() {
  const qc = useQueryClient();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 4000);
    return () => window.clearInterval(timer);
  }, []);
  const { data, dataUpdatedAt } = useQuery({
    queryKey: ["connections"],
    queryFn: () => api.connections.list(),
    staleTime: 4000,
    refetchInterval: 8000,
  });
  const kick = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: (id: string) => api.connections.kick(id),
    onSuccess: (result, id) => {
      if (!result.failedNodes?.length) {
        qc.setQueryData<LiveConnection[]>(["connections"], (rows) => rows?.filter((row) => row.id !== id));
      }
      void qc.invalidateQueries({ queryKey: ["connections"] });
      if (result.failedNodes?.length) toast.warning("Disconnected on some nodes. Other nodes could not confirm.");
      else toast.success("Connection dropped");
    },
  });

  const rows = useMemo(() => freshConnections(data ?? [], dataUpdatedAt, now), [data, dataUpdatedAt, now]);
  const activeUsers = new Set(rows.map((r) => r.accountId ?? r.username)).size;
  const perUser = new Map<string, { up: number; down: number }>();
  for (const r of rows) {
    const key = r.accountId ?? r.username;
    if (!perUser.has(key)) perUser.set(key, { up: r.upBps ?? 0, down: r.downBps ?? 0 });
  }
  const totalUp = [...perUser.values()].reduce((s, v) => s + v.up, 0);
  const totalDown = [...perUser.values()].reduce((s, v) => s + v.down, 0);

  const nodes = useMemo(() => listNodes(), []);
  // What the NODES themselves measured. This is the truth for "who is online
  // where": panel-side assignment is only a fallback for rows no node claims.
  const { byNode: measured } = useFleetSessions();

  /** username|ip -> node that is actually serving it right now. */
  const measuredNodeOf = useMemo(() => {
    const m = new Map<string, NodeRow>();
    for (const n of nodes) {
      for (const s of measured[n.id] ?? []) {
        const u = String(s.user ?? "").toLowerCase();
        if (s.ip) m.set(`${u}|${s.ip}`, n);
        if (!m.has(u)) m.set(u, n);
        if (s.accountId && !m.has(`id:${s.accountId}`)) m.set(`id:${s.accountId}`, n);
      }
    }
    return m;
  }, [measured, nodes]);

  // Sessions are only credited to nodes that actually run the matching
  // service (installed + on) and are online — a node without Xray can never
  // show an Xray user as connected.
  const nodeAssign = useMemo(() => {
    const m = new Map<string, NodeRow | null>();
    for (const r of rows) {
      const k = r.accountId ?? r.username;
      const svc: "ssh" | "xray" | "zivpn" =
        r.protocol === "ssh" ? "ssh" : r.protocol === "zivpn" ? "zivpn" : "xray";
      const mk = `${k}|${svc}`;
      if (!m.has(mk)) m.set(mk, nodeForKey(k, { protocol: svc, accountId: r.accountId }));
    }
    return m;
  }, [rows]);
  const assignFor = (r: LiveConnection) => {
    const u = String(r.username ?? "").toLowerCase();
    const hit =
      measuredNodeOf.get(`${u}|${r.ip}`) ??
      (r.accountId ? measuredNodeOf.get(`id:${r.accountId}`) : undefined) ??
      measuredNodeOf.get(u);
    if (hit) return hit;
    const k = r.accountId ?? r.username;
    const svc = r.protocol === "ssh" ? "ssh" : r.protocol === "zivpn" ? "zivpn" : "xray";
    return nodeAssign.get(`${k}|${svc}`) ?? null;
  };

  const byNode = useMemo(() => {
    type Agg = { node: NodeRow; users: Set<string>; ips: Set<string>; up: number; down: number };
    const map = new Map<string, Agg>();
    nodes.forEach((n) => {
      if (n.status !== "disabled")
        map.set(n.id, { node: n, users: new Set(), ips: new Set(), up: 0, down: 0 });
    });
    // 1. Node-measured sessions decide who counts as online on which node.
    for (const [nodeId, sessions] of Object.entries(measured)) {
      const a = map.get(nodeId);
      if (!a) continue;
      for (const s of sessions) {
        a.users.add(String(s.accountId || s.user).toLowerCase());
        if (s.ip) a.ips.add(s.ip);
      }
    }
    // 2. Live speed comes from the panel's per-connection rates.
    const counted = new Set<string>();
    for (const r of rows) {
      const k = r.accountId ?? r.username;
      const n = assignFor(r);
      if (!n) continue;
      const a = map.get(n.id);
      if (!a) continue;
      a.users.add(String(k).toLowerCase());
      if (r.ip) a.ips.add(r.ip);
      if (counted.has(`${n.id}|${k}`)) continue;
      counted.add(`${n.id}|${k}`);
      a.up += r.upBps ?? 0;
      a.down += r.downBps ?? 0;
    }
    return [...map.values()].sort((x, y) => y.users.size - x.users.size);
  }, [rows, nodes, nodeAssign, measured]);

  return (
    <PageBody>
      <PageHeader
        icon={Activity}
        eyebrow="Fleet telemetry"
        title="Live sessions"
        description="Real-time sessions, throughput and per-node distribution across the fleet."
      />

      <div className={GRID_3}>
        <StatCard
          label="Active connections"
          value={<SmoothText>{String(activeUsers)}</SmoothText>}
          icon={Users}
          tone="primary"
          hint="unique users online now"
        />
        <StatCard
          label="Downstream now"
          value={<SmoothText>{fmtBps(totalDown)}</SmoothText>}
          icon={ArrowDown}
          trend="up"
          tone="success"
          hint="aggregate rx across fleet"
        />
        <StatCard
          label="Upstream now"
          value={<SmoothText>{fmtBps(totalUp)}</SmoothText>}
          icon={ArrowUp}
          tone="info"
          hint="aggregate tx across fleet"
        />
      </div>

      <SpeedHistoryCard
        storeKey="sessions:fleet"
        serverId="__fleet__"
        title="Speed history"
        downBps={totalDown}
        upBps={totalUp}
      />

      {/* Per-node online strip */}
      <section className="space-y-4">
        <SectionRule label="Sessions by node">
            <span className="mono text-[10px] font-medium tabular-nums text-muted-foreground">
              {byNode.length} node{byNode.length === 1 ? "" : "s"}
            </span>
        </SectionRule>
        <div>
          {byNode.length === 0 ? (
            <EmptyState
              inset
              icon={Server}
              title="No nodes registered"
              description="Install a node to start serving connections."
            />
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {byNode.map((a) => {
                const online = a.users.size > 0;
                return (
                  <Link
                    key={a.node.id}
                    to="/nodes/$id"
                    params={{ id: a.node.id }}
                    className={cn(
                      "rail group relative block overflow-hidden rounded-xl border border-border/60 surface p-3.5 transition-colors hover:border-primary/40 hover:bg-muted/20",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                      online ? "rail-success" : "rail-offline",
                    )}
                  >
                    <div className="relative flex items-start gap-3">
                      <div className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-border/60 bg-muted">
                        <CountryFlag code={a.node.country} className="h-6 rounded-[1px]" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="mono truncate text-xs font-semibold text-foreground group-hover:text-primary">
                            {a.node.id}
                          </span>
                          <span
                            className={cn(
                              "relative ml-auto inline-flex h-2 w-2 rounded-full",
                              online
                                ? "bg-success motion-safe:dot-pulse"
                                : "bg-muted-foreground/40",
                            )}
                          />
                          {a.node.isMaster && (
                            <Badge
                              variant="default"
                              size="xs"
                            >
                              Master
                            </Badge>
                          )}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {countryName(a.node.country)}
                          {a.node.tag ? ` · ${a.node.tag}` : ""}
                        </div>
                        <div className="mt-2 flex items-baseline gap-2">
                          <StatValue className="text-2xl">
                            <SmoothText>{String(a.users.size)}</SmoothText>
                          </StatValue>
                          <span className="stat-label">online</span>
                          <span className="mono ml-auto rounded-full border border-border/60 bg-muted/20 px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                            {a.ips.size} IP{a.ips.size === 1 ? "" : "s"}
                          </span>
                        </div>
                        <div className="mono mt-1 flex items-center gap-2.5 text-[11px] text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <ArrowDown className="h-3 w-3 text-success" />
                            <SmoothText>{fmtBps(a.down)}</SmoothText>
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <ArrowUp className="h-3 w-3 text-primary" />
                            <SmoothText>{fmtBps(a.up)}</SmoothText>
                          </span>
                        </div>
                        <span className="mt-1.5 inline-block text-[10px] font-medium text-primary/80 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                          Open node →
                        </span>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <Card className="overflow-hidden">
        <CardHeaderRow
          icon={Activity}
          title="Session table"
          meta={<StatusChip status="online" label="live · 12s" />}
        />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>User</TableHead>
              <TableHead>Node</TableHead>
              <TableHead>Protocol</TableHead>
              <TableHead>IP</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Device</TableHead>
              <TableHead>Live speed</TableHead>
              <TableHead>Rx / Tx</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(() => {
              const seen = new Set<string>();
              return rows.map((r: LiveConnection) => {
                const key = r.accountId ?? r.username;
                const first = !seen.has(key);
                seen.add(key);
                const shared = r.sharedRate;
                const node = assignFor(r);
                return (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">
                      <Link
                        to="/accounts/$id"
                        params={{ id: r.accountId ?? r.username }}
                        className="hover:text-primary hover:underline underline-offset-4"
                      >
                        {r.username}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {node ? (
                        <span className="mono inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-background/50 px-1.5 py-0.5 text-xs">
                          <CountryFlag code={node.country} className="h-3 rounded-[1px]" />
                          <span className="text-foreground/90">{node.id}</span>
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="mono">
                        {PROTOCOL_LABELS[r.protocol]}
                      </Badge>
                    </TableCell>
                    <TableCell className="mono text-xs">{r.ip}</TableCell>
                    <TableCell className="text-xs">
                      {r.country}
                      {r.city ? ` · ${r.city}` : ""}
                    </TableCell>
                    <TableCell className="text-xs">{r.device}</TableCell>
                    <TableCell className="mono text-xs">
                      {shared && !first ? (
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="text-muted-foreground/60">— shared —</span>
                            </TooltipTrigger>
                            <TooltipContent>
                              Per-device speed isn't tracked for this protocol. Total shown on the
                              first row for this account.
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      ) : (
                        <span>
                          ↓ <SmoothText>{fmtBps(r.downBps ?? 0)}</SmoothText> · ↑{" "}
                          <SmoothText>{fmtBps(r.upBps ?? 0)}</SmoothText>
                          {shared && (
                            <span className="ml-1 text-[10px] font-medium text-muted-foreground">
                              (shared)
                            </span>
                          )}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="mono text-xs">
                      ↓ <SmoothBytes value={r.txBytes} /> · ↑ <SmoothBytes value={r.rxBytes} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:bg-destructive/10"
                        disabled={kick.isPending || !["ssh", "vless", "vmess", "trojan"].includes(r.protocol) || !r.ip || r.ip.startsWith("via ")}
                        onClick={() => kick.mutate(r.id)}
                      >
                        <X className="mr-1 h-3.5 w-3.5" /> Kick
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              });
            })()}

            {/* Sessions the nodes measured that the panel's own table doesn't
                know about yet — without these the tab looks empty while users
                are clearly connected on the nodes. */}
            {(() => {
              const known = new Set(rows.map((r) => `${String(r.username).toLowerCase()}|${r.ip}`));
              const extra: { node: NodeRow; s: NodeSessionRow }[] = [];
              for (const n of nodes) {
                for (const s of measured[n.id] ?? []) {
                  const k = `${String(s.user).toLowerCase()}|${s.ip}`;
                  if (known.has(k)) continue;
                  known.add(k);
                  extra.push({ node: n, s });
                }
              }
              return extra.map(({ node, s }) => (
                <TableRow key={`m:${node.id}:${s.user}:${s.ip}`}>
                  <TableCell className="font-medium">
                    {s.accountId ? (
                      <Link
                        to="/accounts/$id"
                        params={{ id: s.accountId }}
                        className="hover:text-primary hover:underline underline-offset-4"
                      >
                        {s.user}
                      </Link>
                    ) : (
                      s.user
                    )}
                  </TableCell>
                  <TableCell>
                    <span className="mono inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-background/50 px-1.5 py-0.5 text-xs">
                      <CountryFlag code={node.country} className="h-3 rounded-[1px]" />
                      <span className="text-foreground/90">{node.id}</span>
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="mono">
                      {s.protocol || "—"}
                    </Badge>
                  </TableCell>
                  <TableCell className="mono text-xs">{s.ip || "—"}</TableCell>
                  <TableCell className="text-xs">{s.country ?? "—"}</TableCell>
                  <TableCell className="text-xs">—</TableCell>
                  <TableCell className="mono text-xs text-muted-foreground">
                    measured on node
                  </TableCell>
                  <TableCell className="mono text-xs">—</TableCell>
                  <TableCell className="text-right text-xs text-muted-foreground">
                    {s.accountId && s.ip && ["ssh", "vless", "vmess", "trojan"].includes(s.protocol) ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:bg-destructive/10"
                        disabled={kick.isPending || s.ip.startsWith("via ")}
                        onClick={() => kick.mutate(`${s.accountId}:${s.ip}`)}
                      >
                        <X className="mr-1 h-3.5 w-3.5" /> Kick
                      </Button>
                    ) : "—"}
                  </TableCell>
                </TableRow>
              ));
            })()}

            {rows.length === 0 && Object.values(measured).every((v) => v.length === 0) && (
              <TableRow>
                <TableCell colSpan={9} className="p-0">
                  <EmptyState inset icon={Activity} title="No active sessions" />
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
    </PageBody>
  );
}

function fmtBps(bps: number) {
  if (!bps || bps < 1) return "0 bps";
  const units = ["bps", "Kbps", "Mbps", "Gbps"];
  let i = 0;
  let v = bps;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 2 : v < 100 && i > 0 ? 1 : 0)} ${units[i]}`;
}
