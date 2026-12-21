import { CountryFlag } from "@/components/ui/country-flag";
// Global Infrastructure Map — every VPN node on a real world map.
//
// Nothing on this surface is synthetic: node positions come from the node's
// admin-configured country/city (never IP geolocation, never a self-reported
// heartbeat coordinate) so a node's map position always matches what an
// admin set. Status, CPU/RAM/disk, sessions, protocols and traffic all come
// from the live heartbeat feed and the durable per-node traffic ledger — the
// same sources the node pages read.
//
// The interactive map itself is a lazy-loaded canvas renderer
// (src/components/map/canvas-world-map.tsx) so the topojson/d3-geo machinery
// used for geo projection never blocks first paint.

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { feature } from "topojson-client";
import { geoEquirectangular } from "d3-geo";
import worldTopo from "world-atlas/countries-110m.json";
import {
  Activity, AlertTriangle, Cpu, Globe2, HardDrive, Minus, Plus, Crosshair, X,
  Gauge, Search, Server, Signal, Wifi,
} from "lucide-react";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api, formatBytes } from "@/lib/api";
import { useBeatsQuery } from "@/lib/panel-queries";
import { withMasterBeat } from "@/lib/master-beat";
import { listNodes, liveStatus, isNodeUp, flagFor, countryName, type NodeRow, type LiveStatus } from "@/lib/nodes-store";
import { listProviders } from "@/lib/infra-providers-store";
import { homeNodesFor } from "@/lib/account-node-scope-store";
import { useNodeTrafficTotals } from "@/lib/node-traffic-totals";
import { useNodeAlerts } from "@/lib/node-alerts-store";
import { resolveAdminGeo, type GeoPrecision } from "@/lib/geo-coords";
import { fmtAgo } from "@/lib/user-presence-store";
import { useFleetIpIntel, isPublicIp, type IpIntel } from "@/lib/ip-intel";
import { fmtMbps } from "@/lib/node-bench-store";
import { useFleetCapacity } from "@/lib/fleet-capacity";
import type { CanvasMapNode, CanvasWorldMapCluster, CanvasWorldMapHandle } from "@/components/map/canvas-world-map";

const CanvasWorldMap = lazy(() => import("@/components/map/canvas-world-map"));

// ---------- geo projection ---------------------------------------------------
// Maps lat/lon to the 960x480 map space used by CanvasWorldMap.

const W = 960;
const H = 480;

const land = feature(worldTopo as never, (worldTopo as never as { objects: { countries: unknown } }).objects.countries as never) as unknown as {
  type: "FeatureCollection";
  features: unknown[];
};

const projection = geoEquirectangular().fitSize([W, H], land as never);
function project(lat: number, lon: number): [number, number] {
  const p = projection([lon, lat]);
  return p ? [p[0], p[1]] : [W / 2, H / 2];
}

// ---------- status colours ---------------------------------------------------

type MapStatus = "online" | "warning" | "offline" | "maintenance" | "disabled" | "pending";

const STATUS_META: Record<MapStatus, { label: string; dot: string; text: string; ring: string; canvasHex: string }> = {
  online:      { label: "Online",      dot: "bg-success",  text: "text-success",  ring: "border-success/40", canvasHex: "#22c55e" },
  warning:     { label: "Warning",     dot: "bg-warning", text: "text-warning", ring: "border-warning/40", canvasHex: "#f59e0b" },
  offline:     { label: "Offline",     dot: "bg-destructive", text: "text-destructive", ring: "border-destructive/40", canvasHex: "#ef4444" },
  maintenance: { label: "Maintenance", dot: "bg-primary", text: "text-primary", ring: "border-primary/40", canvasHex: "#06b6d4" },
  disabled:    { label: "Disabled",    dot: "bg-muted-foreground", text: "text-muted-foreground", ring: "border-border/60", canvasHex: "#64748b" },
  pending:     { label: "Pending",     dot: "bg-muted-foreground", text: "text-muted-foreground", ring: "border-border/60", canvasHex: "#64748b" },
};

function mapStatus(live: LiveStatus, cpu: number, ram: number, disk: number): MapStatus {
  if (live === "disabled") return "disabled";
  if (live === "maintenance") return "maintenance";
  if (live === "installing" || live === "pending") return "pending";
  if (live === "offline") return "offline";
  if (cpu >= 90 || ram >= 90 || disk >= 90) return "warning";
  return "online";
}

// ---------- types ------------------------------------------------------------

interface Beat {
  lastSeenAt?: number; cpu?: number; ram?: number; disk?: number;
  cores?: number; ramTotalBytes?: number; ramUsedBytes?: number;
  diskTotalBytes?: number; diskUsedBytes?: number;
  nicIn?: number; nicOut?: number; rxBytes?: number; txBytes?: number;
  version?: string; ip?: string; vpnDomain?: string; panelDomain?: string;
  onlineUsers?: string[]; sessions?: { user?: string }[];
  services?: Record<string, { installed?: boolean; running?: boolean; uptime?: number }>;
  lat?: number; lon?: number; latitude?: number; longitude?: number;
}

interface MapNode {
  row: NodeRow;
  beat: Beat | undefined;
  status: MapStatus;
  lat: number; lon: number; precision: GeoPrecision;
  x: number; y: number;
  cpu: number; ram: number; disk: number;
  users: number; active: number;
  bytes: number;
  downBps: number; upBps: number;
  uptimeMs: number;
  heartbeatAt: number;
  protocols: string[];
  provider: string;
  host: string;
  ip: string;
  /** Live network identity resolved from the node's public IP — informational
   *  only (hover card / search), never used to place the marker. */
  intel?: IpIntel;
}

// ---------- component --------------------------------------------------------

export function GlobalInfraMap() {
  const [rows, setRows] = useState<NodeRow[]>([]);
  const [beats, setBeats] = useState<Record<string, Beat>>({});
  const alerts = useNodeAlerts();
  const accountsQ = useQuery({ queryKey: ["accounts"], queryFn: () => api.accounts.list(), refetchInterval: 30_000 });
  // Accounts are needed to fold the identity aliases one account can be
  // reported under, otherwise a node's total counts the same bytes twice.
  const traffic = useNodeTrafficTotals(accountsQ.data ?? []);

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<MapStatus | "all">("all");
  const [clustering, setClustering] = useState(false);
  const [hover, setHover] = useState<{ id: string; label: string; count: number; x: number; y: number } | null>(null);
  /** Region drilled into from the map — shown in the side panel. */
  const [selection, setSelection] = useState<{ label: string; ids: string[] } | null>(null);
  const navigate = useNavigate();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<CanvasWorldMapHandle | null>(null);

  useEffect(() => { setRows(listNodes()); }, []);

  // Live heartbeat snapshot from the shared ["panel","beats"] query — one
  // request for the whole page instead of a private 5s timer per card.
  const { data: rawBeats } = useBeatsQuery<Beat>(5_000);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const merged = await withMasterBeat<Record<string, Beat>>((rawBeats ?? {}) as Record<string, Beat>);
        if (alive) { setBeats(merged); setRows(listNodes()); }
      } catch { /* feed handles its own errors */ }
    })();
    return () => { alive = false; };
  }, [rawBeats]);

  const accounts = accountsQ.data ?? [];

  // Network intelligence for every public node IP — country, datacentre city,
  // ASN and carrier — shown in the hover card / used for search only. Marker
  // placement never uses this; it comes from the admin-set country/city.
  const fleetIps = useMemo(
    () => rows.map((r) => r.ip || beats[r.id]?.ip || "").filter(isPublicIp),
    [rows, beats],
  );
  const intelByIp = useFleetIpIntel(fleetIps);

  const nodes: MapNode[] = useMemo(() => {
    const providers = listProviders();
    const ids = new Set(rows.map((r) => r.id));
    const masterId = rows.find((r) => r.isMaster)?.id ?? rows[0]?.id ?? "";

    // Assigned users per node, resolved through the account node scope.
    const userCount = new Map<string, number>();
    for (const a of accounts) {
      for (const nid of homeNodesFor(a, ids, masterId)) {
        userCount.set(nid, (userCount.get(nid) ?? 0) + 1);
      }
    }

    const out: MapNode[] = [];
    for (const row of rows) {
      const beat = beats[row.id];
      const ip = row.ip || beat?.ip || "";
      const intel = intelByIp[ip];
      // Placement comes only from the admin-entered country/city — never the
      // node's own reported coordinates and never IP geolocation.
      const geo = resolveAdminGeo({ country: row.country, city: row.city }) || 
                 (row.isMaster ? { lat: 0, lon: 0, precision: "unknown" } : null);
      if (!geo) continue;
      const lat = geo.lat;
      const lon = geo.lon;

      const live = liveStatus(row);
      const up = isNodeUp(live) && !!beat;
      const ramTotal = Number(beat?.ramTotalBytes ?? 0);
      const ramUsed = Number(beat?.ramUsedBytes ?? 0);
      const diskTotal = Number(beat?.diskTotalBytes ?? 0);
      const diskUsed = Number(beat?.diskUsedBytes ?? 0);
      const cpu = up ? Math.round(Number(beat?.cpu ?? 0)) : 0;
      const ram = up ? (ramTotal > 0 ? Math.round((ramUsed / ramTotal) * 100) : Math.round(Number(beat?.ram ?? 0))) : 0;
      const disk = up ? (diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 100) : Math.round(Number(beat?.disk ?? 0))) : 0;

      const online = (beat?.onlineUsers ?? []).filter(Boolean);
      const active = up ? online.length : 0;
      const services = beat?.services ?? {};
      const protocols = Object.entries(services)
        .filter(([, s]) => s?.installed && s?.running)
        .map(([name]) => name);
      const uptimeMs = Math.max(0, ...Object.values(services).map((s) => Math.max(0, Number(s?.uptime ?? 0)) * 1000), 0);
      const [x, y] = project(lat, lon);

      out.push({
        row, beat, status: mapStatus(live, cpu, ram, disk),
        lat, lon, precision: geo.precision, x, y,
        cpu, ram, disk,
        users: userCount.get(row.id) ?? 0,
        active,
        bytes: Math.max(0, traffic[row.id] ?? 0),
        downBps: up && active > 0 ? Math.max(0, Number(beat?.nicOut ?? 0)) : 0,
        upBps: up && active > 0 ? Math.max(0, Number(beat?.nicIn ?? 0)) : 0,
        uptimeMs,
        heartbeatAt: Number(beat?.lastSeenAt ?? row.lastSeenAt ?? 0),
        protocols,
        provider: providers.find((p) => p.id === row.providerId)?.name ?? "—",
        host: row.vpnDomain || row.panelDomain || beat?.vpnDomain || beat?.panelDomain || row.tag || row.id,
        ip: row.ip || beat?.ip || "—",
        intel,
      });
    }
    return out;
  }, [rows, beats, accounts, traffic, intelByIp]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return nodes.filter((nd) => {
      if (statusFilter !== "all" && nd.status !== statusFilter) return false;
      if (!q) return true;
      return [
        nd.row.id, nd.row.tag, nd.host, nd.ip, nd.provider, nd.row.city, nd.row.country,
        countryName(nd.row.country),
        nd.intel?.city, nd.intel?.country, nd.intel?.asn, nd.intel?.isp, nd.intel?.org,
      ]
        .some((v) => String(v ?? "").toLowerCase().includes(q));
    });
  }, [nodes, query, statusFilter]);

  const totals = useMemo(() => {
    const count = (s: MapStatus) => nodes.filter((nd) => nd.status === s).length;
    const withMetrics = nodes.filter((nd) => nd.status === "online" || nd.status === "warning");
    const avg = (pick: (nd: MapNode) => number) =>
      withMetrics.length ? Math.round(withMetrics.reduce((a, nd) => a + pick(nd), 0) / withMetrics.length) : 0;
    return {
      nodes: nodes.length,
      online: count("online") + count("warning"),
      offline: count("offline"),
      users: nodes.reduce((a, nd) => a + nd.users, 0),
      active: nodes.reduce((a, nd) => a + nd.active, 0),
      bytes: nodes.reduce((a, nd) => a + nd.bytes, 0),
      cpu: avg((nd) => nd.cpu),
      ram: avg((nd) => nd.ram),
      disk: avg((nd) => nd.disk),
      alerts: alerts.length,
    };
  }, [nodes, alerts]);

  // Network capacity of the whole GRVPN fleet: the sum of what each node
  // measured for itself. Add a node and its Mbps join the total; delete or
  // disable one and they leave it.
  const capacity = useFleetCapacity(rows);

  // Markers handed to the canvas renderer — country-level clustering happens
  // inside CanvasWorldMap when `clustering` is on.
  const canvasNodes: CanvasMapNode[] = useMemo(
    () => visible.map((nd) => ({
      id: nd.row.id,
      lat: nd.lat,
      lon: nd.lon,
      // Canvas 2D does not reliably accept modern CSS token values such as
      // `oklch(...)` on every deployed browser. Feed it stable sRGB colours
      // so one unsupported gradient cannot abort the whole map draw.
      hex: STATUS_META[nd.status].canvasHex,
      countryCode: (nd.row.country || "").toUpperCase(),
      countryLabel: countryName(nd.row.country) || (nd.row.country || "").toUpperCase(),
      label: nd.row.tag || nd.row.id,
      flag: flagFor(nd.row.country),
      asn: nd.intel?.asn || "",
      glow: nd.status === "online",
    })),
    [visible],
  );

  const selectedNodes = useMemo(
    () => (selection ? selection.ids.map((id) => nodes.find((nd) => nd.row.id === id)).filter(Boolean) as MapNode[] : []),
    [selection, nodes],
  );

  const hovered = hover ? nodes.find((nd) => nd.row.id === hover.id) ?? null : null;

  const handleSelect = (cluster: CanvasWorldMapCluster) => {
    setSelection({ label: cluster.label, ids: cluster.ids });
  };

  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 bg-muted/20 px-5 py-4">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-display text-lg text-foreground">
            <Globe2 className="h-4 w-4 text-primary" /> Global infrastructure map
          </h2>
        </div>
        <Badge variant="outline" className="mono gap-1.5 text-[11px]">
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-70" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-success" />
          </span>
          Live
        </Badge>
      </div>

      {/* Global statistics */}
      <div className="grid grid-cols-2 gap-px border-b border-border/60 bg-border/40 sm:grid-cols-3 lg:grid-cols-5">
        <MiniStat icon={Server}   label="Nodes"    value={String(totals.nodes)} />
        <MiniStat icon={Signal}   label="Online"   value={`${totals.online}/${totals.nodes}`} accent="text-success" />
        <MiniStat icon={Wifi}     label="Offline"  value={String(totals.offline)} accent={totals.offline ? "text-destructive" : undefined} />
        <MiniStat icon={HardDrive} label="Traffic" value={formatBytes(totals.bytes)} />
        <MiniStat icon={AlertTriangle} label="Alerts" value={String(totals.alerts)} accent={totals.alerts ? "text-warning" : undefined} />
      </div>
      <div className="grid grid-cols-3 gap-px border-b border-border/60 bg-border/40">
        <MiniStat icon={Cpu}       label="Avg CPU"  value={`${totals.cpu}%`} />
        <MiniStat icon={Activity}  label="Avg RAM"  value={`${totals.ram}%`} />
        <MiniStat icon={HardDrive} label="Avg disk" value={`${totals.disk}%`} />
      </div>

      {/* Network capacity — summed from each node's own speedtest */}
      <div className="grid grid-cols-2 gap-px border-b border-border/60 bg-border/40">
        <MiniStat
          icon={Gauge} label="Network capacity" accent="text-primary"
          value={fmtMbps(capacity.usableMbps)}
          hint={`measured on ${capacity.countedNodes}/${capacity.totalNodes} nodes`}
        />
        <MiniStat
          icon={HardDrive} label="Serving budget"
          // No benchmark anywhere in the fleet means there is nothing to derive a
          // budget from — show a dash rather than an invented "0 TiB/mo".
          value={capacity.countedNodes === 0 ? "—" : `${capacity.monthlyTiB} TiB/mo`}
          hint={
            capacity.countedNodes === 0
              ? "run a benchmark to measure real throughput"
              : capacity.unmeasured
                ? `${capacity.unmeasured} node(s) not benchmarked yet`
                : "all nodes benchmarked"
          }
          accent={capacity.unmeasured ? "text-warning" : undefined}
        />

      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-3">
        <div className="relative min-w-[190px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search node, host, IP, provider, country…"
            className="h-9 pl-8 text-sm"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          <FilterChip active={statusFilter === "all"} onClick={() => setStatusFilter("all")} label={`All (${nodes.length})`} />
          {(Object.keys(STATUS_META) as MapStatus[]).map((s) => {
            const count = nodes.filter((nd) => nd.status === s).length;
            if (!count && s !== "online") return null;
            return (
              <FilterChip
                key={s}
                active={statusFilter === s}
                onClick={() => setStatusFilter(s)}
                label={`${STATUS_META[s].label} (${count})`}
                dot={STATUS_META[s].dot}
              />
            );
          })}
        </div>
        <label
          className="flex items-center gap-2 text-xs text-foreground/70"
          title="Cluster: nodes in the same country AND on the same ASN are merged into one numbered bubble. Nodes on different networks always stay separate. Turn it off to draw every node individually."
        >
          <Switch checked={clustering} onCheckedChange={setClustering} /> Cluster
        </label>

      </div>

      {/* Map — full width. The node detail panel is an overlay ON the map that
          only exists after a click, so nothing steals map space by default. */}
      <div ref={wrapRef} className="relative min-w-0 bg-background">

        <div className="relative">
          <Suspense fallback={<MapSkeleton />}>
            <CanvasWorldMap
              ref={mapRef}
              nodes={canvasNodes}
              clustering={clustering}
              onSelect={handleSelect}
              onHover={setHover}
              selectedIds={selection?.ids}
              className="block h-[360px] w-full sm:h-[460px] lg:h-[560px]"
            />
          </Suspense>

          {/* Floating map controls */}
          <div className="absolute right-3 top-3 z-20 flex flex-col overflow-hidden rounded-xl border border-border/60 bg-background/80 elev-2 backdrop-blur">
            <button
              onClick={() => mapRef.current?.zoomBy(1.5)}
              aria-label="Zoom in"
              className="grid h-8 w-8 place-items-center text-foreground/80 transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <span className="h-px bg-border/60" />
            <button
              onClick={() => mapRef.current?.zoomBy(1 / 1.5)}
              aria-label="Zoom out"
              className="grid h-8 w-8 place-items-center text-foreground/80 transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="h-px bg-border/60" />
            <button
              onClick={() => mapRef.current?.reset()}
              aria-label="Reset view"
              title="Reset view (or double-click the map)"
              className="grid h-8 w-8 place-items-center text-foreground/80 transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <Crosshair className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Hover card — what this node is and how far away it is from you */}
          {hovered && hover && !selection && (
            <div
              className="pointer-events-none absolute z-20 w-60 rounded-xl border border-border/70 bg-background/95 p-3 elev-3 backdrop-blur"
              style={{
                left: Math.min(Math.max(8, hover.x + 14), Math.max(8, (wrapRef.current?.clientWidth ?? 600) - 252)),
                top: Math.max(8, hover.y - 12),
              }}
            >
              <div className="flex items-center gap-2">
                <span className="text-base leading-none"><CountryFlag code={hovered.row.country} /></span>
                <span className="mono min-w-0 flex-1 truncate text-[11px] text-foreground">{hovered.row.id}</span>
                <span className={`flex items-center gap-1 text-[10px] font-medium ${STATUS_META[hovered.status].text}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${STATUS_META[hovered.status].dot}`} />
                  {STATUS_META[hovered.status].label}
                </span>
              </div>
              <dl className="mt-2 space-y-1">
                <HoverRow label="Country" value={
                  hovered.row.country && hovered.row.country.toUpperCase() !== "XX"
                    ? `${countryName(hovered.row.country)} (${hovered.row.country.toUpperCase()})`
                    : hovered.intel?.country ? `${hovered.intel.country} (${hovered.intel.countryCode})` : "—"
                } />
                <HoverRow label="City" value={hovered.row.city || hovered.intel?.city || "—"} />
                <HoverRow label="Carrier" value={hovered.intel?.isp || hovered.intel?.org || "—"} />
                <HoverRow label="IP" value={hovered.ip} />
                <HoverRow label="Traffic" value={formatBytes(hovered.bytes)} />
                <HoverRow label="CPU / RAM" value={`${hovered.cpu}% / ${hovered.ram}%`} />
                <HoverRow label="Heartbeat" value={hovered.heartbeatAt ? fmtAgo(Date.now() - hovered.heartbeatAt) : "never"} />
              </dl>
              <p className="mt-2 text-[10px] text-muted-foreground">Click to open the node info panel.</p>
            </div>
          )}

          {/* Node info panel — opens over the map on click, closable */}
          {selection && selectedNodes.length > 0 && (
            <aside className="absolute inset-y-3 left-3 z-30 flex w-[min(340px,calc(100%-1.5rem))] animate-in flex-col overflow-hidden rounded-2xl border border-border/60 bg-background/90 elev-3 backdrop-blur-md slide-in-from-left-2 fade-in duration-200">
              <div className="flex items-start justify-between gap-2 border-b border-border/60 px-4 py-3">
                <div className="min-w-0">
                  <div className="truncate font-display text-sm text-foreground">{selection.label}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {selectedNodes.length} node{selectedNodes.length === 1 ? "" : "s"} ·{" "}
                    {selectedNodes.filter((nd) => nd.status === "online" || nd.status === "warning").length} online ·{" "}
                    {formatBytes(selectedNodes.reduce((a, nd) => a + nd.bytes, 0))}
                  </div>
                </div>
                <button
                  onClick={() => setSelection(null)}
                  aria-label="Close node info"
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-border/60 text-foreground/70 transition-colors hover:bg-muted/50 hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto">
                {selectedNodes.map((nd) => {
                  const meta = STATUS_META[nd.status];
                  const it = nd.intel;
                  const prov = providerLabel(nd.row);
                  return (
                    <div key={nd.row.id} className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="text-sm leading-none"><CountryFlag code={it?.countryCode || nd.row.country} /></span>
                        <span className="mono min-w-0 flex-1 truncate text-[11px] text-foreground">{nd.row.tag || nd.row.id}</span>
                        <span className={`flex items-center gap-1 text-[10px] font-medium ${meta.text}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />{meta.label}
                        </span>
                      </div>
                      <div className="mono mt-1 truncate text-[11px] text-muted-foreground">{nd.ip}</div>

                      <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10px] text-foreground/70">
                        <span>Users · <b className="mono text-foreground">{nd.active}/{nd.users}</b></span>
                        <span>CPU · <b className="mono text-foreground">{nd.cpu}%</b></span>
                        <span>RAM · <b className="mono text-foreground">{nd.ram}%</b></span>
                        <span>Traffic · <b className="mono text-foreground">{formatBytes(nd.bytes)}</b></span>
                        <span>Beat · <b className="mono text-foreground">{nd.heartbeatAt ? fmtAgo(Date.now() - nd.heartbeatAt) : "never"}</b></span>
                      </div>

                      {/* Keyless IP intelligence (ipwho.is / ipapi.co) */}
                      <dl className="mt-2.5 space-y-1 rounded-lg border border-border/50 bg-muted/20 px-2.5 py-2">
                        <HoverRow label="Location" value={[it?.city, it?.region, it?.country].filter(Boolean).join(", ") || "—"} />
                        <HoverRow label="Carrier" value={it?.isp || "—"} />
                        <HoverRow label="Org" value={it?.org || "—"} />
                        <HoverRow label="ASN" value={it?.asn || "—"} />
                        <HoverRow label="Timezone" value={it?.timezone || "—"} />
                        <HoverRow label="Coords" value={it ? `${it.lat.toFixed(2)}, ${it.lon.toFixed(2)}` : "—"} />
                        <HoverRow label="Provider" value={prov} />
                      </dl>

                      <button
                        onClick={() => void navigate({ to: "/nodes/$id", params: { id: nd.row.id } })}
                        className="mt-2.5 w-full rounded-lg border border-border/60 px-2 py-1.5 text-[10px] font-medium text-foreground/80 transition-colors hover:bg-muted/40 hover:text-foreground"
                      >
                        Open node dashboard
                      </button>
                    </div>
                  );
                })}

              </div>
            </aside>
          )}

          <div className="pointer-events-none absolute bottom-3 right-3 flex flex-wrap justify-end gap-2 rounded-lg border border-border/50 bg-background/70 px-2.5 py-1.5 backdrop-blur">
            {(Object.keys(STATUS_META) as MapStatus[]).map((s) => (
              <span key={s} className="flex items-center gap-1.5 text-[10px] font-medium text-foreground/70">
                <span className={`h-1.5 w-1.5 rounded-full ${STATUS_META[s].dot}`} /> {STATUS_META[s].label}
              </span>
            ))}
          </div>
          {visible.length === 0 && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center">
              <span className="rounded-lg border border-border/60 bg-background/80 px-3 py-2 text-xs text-foreground/70">
                No nodes match the current filter.
              </span>
            </div>
          )}
        </div>
      </div>

    </Card>
  );
}

// ---------- small pieces -----------------------------------------------------

function MapSkeleton() {
  return (
    <div className="flex h-[320px] w-full animate-pulse items-center justify-center bg-[oklch(0.16_0.02_285)] sm:h-[420px] lg:h-[520px]">
      <Globe2 className="h-8 w-8 text-muted-foreground/40" />
    </div>
  );
}

// Provider attribution for a node, resolved from the infra-providers store.
function providerLabel(row: NodeRow): string {
  if (!row.providerId) return "unassigned";
  const p = listProviders().find((x) => x.id === row.providerId);
  if (!p) return row.providerId;
  const plan = p.plans?.find((pl) => pl.id === row.providerPlanId);
  return plan ? `${p.name} · ${plan.name}` : p.name;
}

function HoverRow({ label, value }: { label: string; value: string }) {

  return (
    <div className="grid grid-cols-[minmax(0,74px)_minmax(0,1fr)] items-baseline gap-2">
      <dt className="truncate text-[10px] font-medium text-muted-foreground">{label}</dt>
      <dd className="mono min-w-0 truncate text-right text-[11px] text-foreground">{value}</dd>
    </div>
  );
}

function MiniStat({ icon: Icon, label, value, accent, hint }: {
  icon: typeof Server; label: string; value: string; accent?: string; hint?: string;
}) {
  return (
    <div className="bg-card px-4 py-3">
      <div className="flex items-center gap-1.5 text-[10px] font-medium text-muted-foreground">
        <Icon className="h-3 w-3 shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      <div className={`mt-1 font-display text-lg tabular-nums ${accent ?? "text-foreground"}`}>{value}</div>
      {hint && <div className="text-[10px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

function FilterChip({ active, onClick, label, dot }: { active: boolean; onClick: () => void; label: string; dot?: string }) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
        active ? "border-primary/50 bg-primary/10 text-foreground" : "border-border/60 bg-background/40 text-foreground/70 hover:text-foreground"
      }`}
    >
      {dot && <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />}
      {label}
    </button>
  );
}
