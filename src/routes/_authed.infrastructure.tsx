import { CountryFlag } from "@/components/ui/country-flag";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge, StatusChip, type ChipStatus } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Server,
  Zap,
  ShieldCheck,
  Globe,
  TrendingUp,
  Cpu,
  Plus,
  Trash2,
  Layers,
  Wallet,
  Building2,
  Package,
} from "lucide-react";
import { toast } from "@/lib/toast";
import {
  displayVersion,
  useNodes,
  liveStatus,
  isNodeUp,
  forEachNode,
  updateNodeAgent,
  type NodeRow,
} from "@/lib/nodes-store";
import { listRegions, saveRegion, deleteRegion, regionId, type Region } from "@/lib/regions-store";
import {
  listProviders,
  monthlyCostForNode,
  currentMonthTotal,
  allTimeSpent,
  type InfraProvider,
} from "@/lib/infra-providers-store";
import { api } from "@/lib/api";
import { GlobalInfraMap } from "@/components/global-infra-map";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";
import { PageBody, PageHeader, GRID_3 } from "@/components/patterns/page";
import { StatCard } from "@/components/patterns/stat-card";
import { cn } from "@/lib/utils";
import { subscribeFeed } from "@/lib/node-feed";
import type { Entry } from "@/lib/heartbeat/types";

export const Route = createFileRoute("/_authed/infrastructure")({
  head: () => ({
    meta: [
      { title: "Fleet infrastructure — ReignovaX VPN" },
      {
        name: "description",
        content: "Cluster-wide rollup: capacity, cert expiry, agent versions across every node.",
      },
      { property: "og:title", content: "Fleet infrastructure — ReignovaX VPN" },
      {
        property: "og:description",
        content: "Cluster-wide rollup: capacity, cert expiry, agent versions across every node.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: InfraPage,
});

/** Fleet online-ratio → status rail accent. Colour is never the only signal. */
function fleetRail(online: number, total: number) {
  if (total === 0) return "rail-offline";
  if (online === total) return "rail-success";
  if (online === 0) return "rail-critical";
  return "rail-warning";
}
function fleetStatus(online: number, total: number): ChipStatus {
  if (total === 0 || online === 0) return "offline";
  if (online === total) return "active";
  return "pending";
}

function InfraPage() {
  const rows = useNodes();
  const [beats, setBeats] = useState<
    Record<string, Partial<Entry> & { reportedFingerprint?: string }>
  >({});
  useEffect(() => subscribeFeed((snapshot) => setBeats(snapshot.beats)), []);
  const [upgrading, setUpgrading] = useState(false);
  const [regionRows, setRegionRows] = useState<Region[]>([]);
  const [providers, setProviders] = useState<InfraProvider[]>([]);
  const [panelUsedBytes, setPanelUsedBytes] = useState(0);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Region | null>(null);

  const refresh = () => {
    setRegionRows(listRegions());
    setProviders(listProviders());
  };
  useEffect(() => {
    refresh();
  }, []);
  useEffect(() => {
    // Real panel-wide usage aggregate — surfaces on the master row/tile.
    let cancelled = false;
    api.accounts
      .list()
      .then((accts) => {
        if (cancelled) return;
        const sum = (accts || []).reduce((a, x) => a + (x.usedBytes || 0), 0);
        setPanelUsedBytes(sum);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const regions = useMemo(() => {
    const map = new Map<string, NodeRow[]>();
    rows.forEach((r) => {
      const k = r.country.toUpperCase();
      if (!map.has(k)) map.set(k, []);
      map.get(k)?.push(r);
    });
    return Array.from(map.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [rows]);

  const versionRows = rows.map((row) => {
    const observed = String(beats[row.id]?.version ?? "")
      .trim()
      .replace(/^v/i, "");
    const stored = displayVersion(row);
    const version = [observed, stored].find((value) => /^\d+\.\d+/.test(value));
    return { row, version };
  });
  const knownVersions = new Set(versionRows.flatMap(({ version }) => (version ? [version] : [])));

  const totals = useMemo(() => {
    const online = rows.filter((r) => isNodeUp(liveStatus(r))).length;
    const cap = rows.reduce((a, r) => a + (r.trafficLimitGiB || 0), 0);
    // Prefer live panel-wide aggregate; fall back to per-node counters.
    const perNode = rows.reduce((a, r) => a + (r.trafficUsedBytes || 0), 0);
    const used = Math.max(panelUsedBytes, perNode) / 1024 ** 3;
    return { total: rows.length, online, cap, used };
  }, [rows, panelUsedBytes]);

  const thisMonth = useMemo(() => currentMonthTotal(rows), [rows, providers]);
  const allTime = useMemo(() => allTimeSpent(rows), [rows, providers]);

  return (
    <PageBody>
      <PageHeader
        icon={Layers}
        eyebrow="Fleet capacity"
        title="Fleet infrastructure"
        description="Cluster-wide rollup across every registered node — regions, agent versions, cert posture and cost."
        actions={
          <Button
            variant="secondary"
            size="sm"
            disabled={upgrading}
            onClick={async () => {
              const targets = rows.filter((r) => !r.isMaster && r.status !== "disabled");
              if (!targets.length) {
                toast.error("No eligible nodes");
                return;
              }
              if (
                !confirm(
                  `Update ${targets.length} node(s)? Each node pulls the latest published code and rebuilds itself.`,
                )
              )
                return;
              setUpgrading(true);
              // The button state is the progress indicator; toast only on completion.
              try {
                const res = await forEachNode(updateNodeAgent);
                if (res.ok > 0) {
                  toast.success(`Node update successful · ${res.ok}/${res.ok + res.failed}`, {
                    description: res.failed ? `${res.failed} node(s) did not complete` : undefined,
                    important: true,
                  });
                }
              } catch (e) {
                console.warn("[infrastructure] fleet update failed:", e);
              } finally {
                setUpgrading(false);
              }
            }}
          >
            <TrendingUp className="mr-1.5 h-3.5 w-3.5" />{" "}
            {upgrading ? "Updating nodes…" : "Update all nodes"}
          </Button>
        }
      />

      <GlobalInfraMap />

      <div className="grid gap-3 sm:grid-cols-2">
        <StatCard
          label="Data allowance"
          value={totals.cap ? `${totals.cap} GiB` : "unlimited"}
          icon={Globe}
          tone="info"
        />
        <StatCard
          label="Allowance used"
          value={`${totals.used.toFixed(1)} GiB`}
          icon={Cpu}
          tone="warning"
        />
      </div>

      <Card className="p-0 overflow-hidden">
        <CardHeaderRow
          icon={Globe}
          title="Nodes by country"
          meta={
            <span className="text-micro font-medium text-muted-foreground">
              {regions.length} countr{regions.length === 1 ? "y" : "ies"}
            </span>
          }
        />
        <div className="space-y-2 p-4">
          {regions.map(([code, list]) => {
            const online = list.filter((r) => isNodeUp(liveStatus(r))).length;
            return (
              <div
                key={code}
                className={cn(
                  "rail flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-muted/15 px-3 py-2.5",
                  fleetRail(online, list.length),
                )}
              >
                <div className="flex items-center gap-3">
                  <span className="text-xl leading-none">
                    <CountryFlag code={code} />
                  </span>
                  <span className="text-xs font-semibold text-foreground">{code}</span>
                  <span className="stat-label">
                    {list.length} node{list.length === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {list.map((r) => (
                    <Link key={r.id} to="/nodes/$id" params={{ id: r.id }}>
                      <Badge variant="outline" className="mono hover:border-primary/50">
                        {r.id}
                      </Badge>
                    </Link>
                  ))}
                  <StatusChip
                    status={fleetStatus(online, list.length)}
                    label={`${online}/${list.length} online`}
                  />
                </div>
              </div>
            );
          })}
          {regions.length === 0 && (
            <EmptyState inset icon={Globe} title="No nodes registered yet" />
          )}
        </div>
      </Card>

      <Card className="p-0 overflow-hidden">
        <CardHeaderRow
          icon={Layers}
          title="Region groups"
          meta={
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" /> New region
            </Button>
          }
        />
        <div className="space-y-2 p-4">
          {regionRows.map((r) => {
            const members = rows.filter((n) => r.nodeIds.includes(n.id));
            const online = members.filter((n) => isNodeUp(liveStatus(n))).length;
            return (
              <div
                key={r.id}
                className={cn(
                  "rail rounded-lg border border-border/50 bg-muted/15 px-3 py-2.5",
                  fleetRail(online, members.length),
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Layers className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="font-display text-sm font-semibold tracking-tight">
                      {r.name}
                    </span>
                    <span className="mono text-caption text-muted-foreground">{r.id}</span>
                    {r.priceMultiplier !== 1 && (
                      <Badge variant="outline" className="mono" size="sm">
                        ×{r.priceMultiplier}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary" size="sm">
                      {members.length} node{members.length === 1 ? "" : "s"}
                    </Badge>
                    <StatusChip
                      status={fleetStatus(online, members.length)}
                      label={`${online}/${members.length} online`}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditing(r);
                        setOpen(true);
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:bg-destructive/10"
                      onClick={() => {
                        deleteRegion(r.id);
                        refresh();
                        toast.success("Region removed", { important: true });
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {members.map((n) => (
                    <Link key={n.id} to="/nodes/$id" params={{ id: n.id }}>
                      <Badge variant="outline" className="mono hover:border-primary/50">
                        <CountryFlag code={n.country} /> {n.id}
                      </Badge>
                    </Link>
                  ))}
                  {members.length === 0 && (
                    <span className="text-xs text-muted-foreground">No nodes assigned.</span>
                  )}
                </div>
              </div>
            );
          })}
          {regionRows.length === 0 && (
            <EmptyState
              inset
              icon={Layers}
              title="No region groups yet"
              description="Create one to roll up nodes."
            />
          )}
        </div>
      </Card>

      <RegionDialog
        open={open}
        onOpenChange={setOpen}
        editing={editing}
        nodes={rows}
        onSaved={refresh}
      />

      <Card className="p-0 overflow-hidden">
        <CardHeaderRow
          icon={Wallet}
          title="Infrastructure cost"
          subtitle={
            <span className="text-caption text-muted-foreground">
              Live rollup of what your nodes cost you. Manage providers, plans &amp; per-node
              attribution from{" "}
              <Link to="/providers" className="underline underline-offset-2">
                Providers &amp; cost
              </Link>
              .
            </span>
          }
          meta={
            <Link to="/providers">
              <Button size="sm" variant="secondary">
                <Building2 className="mr-1.5 h-3.5 w-3.5" /> Open providers
              </Button>
            </Link>
          }
        />
        <div className="p-4 space-y-4">
          {/* Fleet spend totals live on the Providers & cost page — here only
              the per-provider split is shown. */}
          {providers.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {providers.map((p) => {
                const owned = rows.filter((n) => n.providerId === p.id);
                const monthly = owned.reduce((a, n) => a + monthlyCostForNode(n, providers), 0);
                return (
                  <Badge key={p.id} variant="outline" className="mono text-micro">
                    {p.name} · {owned.length} node{owned.length === 1 ? "" : "s"} · $
                    {monthly.toFixed(2)}/mo
                  </Badge>
                );
              })}
            </div>
          )}
        </div>
      </Card>

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-5">
        <Card className="overflow-hidden p-0 lg:col-span-2">
          <CardHeaderRow
            icon={Package}
            title="Agent versions"
            meta={
              <Badge variant="outline">
                {knownVersions.size} installed {knownVersions.size === 1 ? "version" : "versions"}
              </Badge>
            }
          />
          <div className="divide-y divide-border/60 px-4">
            {versionRows.map(({ row, version }) => (
              <div key={row.id} className="flex items-center justify-between gap-3 py-3">
                <Link
                  to="/nodes/$id"
                  params={{ id: row.uuid || row.id }}
                  className="min-w-0 truncate text-sm font-medium hover:underline"
                >
                  <CountryFlag code={row.country} /> {row.tag || row.id}
                </Link>
                <Badge variant={version ? "secondary" : "outline"} className="shrink-0 font-mono">
                  {version || "Awaiting report"}
                </Badge>
              </div>
            ))}
            {!versionRows.length && <EmptyState inset icon={Package} title="No nodes registered" />}
          </div>
        </Card>
        <Card className="overflow-hidden p-0 lg:col-span-3">
          <CardHeaderRow icon={ShieldCheck} title="Node TLS identity" />
          <div className="divide-y divide-border/60 px-4">
            {rows.map((row) => {
              const beat = beats[row.id];
              const normalize = (fingerprint?: string) =>
                fingerprint?.toLowerCase().replaceAll(":", "").trim() || "";
              const pinned = normalize(beat?.fingerprint || row.mTlsFingerprint);
              const reported = normalize(beat?.reportedFingerprint);
              const local = row.isMaster || row.id === "local-01";
              const mismatch = !local && !!(pinned && reported && pinned !== reported);
              const stopped = ["disabled", "offline"].includes(liveStatus(row));
              const label = local
                ? "Local node"
                : mismatch
                  ? "Pin mismatch"
                  : pinned
                    ? "Pinned"
                    : stopped
                      ? "Offline · unpinned"
                      : "Awaiting enrollment";
              const status: ChipStatus = local
                ? "active"
                : mismatch
                  ? "pending"
                  : pinned
                    ? "active"
                    : stopped
                      ? "offline"
                      : "pending";
              return (
                <div key={row.id} className="flex items-center justify-between gap-3 py-3">
                  <Link
                    to="/nodes/$id"
                    params={{ id: row.uuid || row.id }}
                    className="min-w-0 truncate text-sm font-medium hover:underline"
                  >
                    <CountryFlag code={row.country} /> {row.tag || row.id}
                  </Link>
                  <StatusChip status={status} label={label} pulse={false} />
                </div>
              );
            })}
            {!rows.length && <EmptyState inset icon={ShieldCheck} title="No nodes registered" />}
          </div>
        </Card>
      </div>
    </PageBody>
  );
}

function RegionDialog({
  open,
  onOpenChange,
  editing,
  nodes,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing: Region | null;
  nodes: NodeRow[];
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [mult, setMult] = useState(1);
  const [members, setMembers] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setMult(editing?.priceMultiplier ?? 1);
    setMembers(editing?.nodeIds ?? []);
  }, [open, editing]);

  const toggle = (id: string) =>
    setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error("Name required");
      return;
    }
    const id = editing?.id ?? regionId(trimmed);
    const row: Region = {
      id,
      name: trimmed,
      nodeIds: members,
      priceMultiplier: mult > 0 ? mult : 1,
      createdAt: editing?.createdAt ?? Date.now(),
    };
    saveRegion(row);
    onSaved();
    onOpenChange(false);
    toast.success(editing ? "Region updated" : "Region created", { important: true });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit region" : "New region"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label className="text-xs">Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="EU-West" />
          </div>
          <div>
            <Label className="text-xs">Default price multiplier</Label>
            <NumberField
              value={mult}
              onChange={(e) => setMult(Number(e.target.value) || 1)}
              min={0.1}
              step={0.05}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Applied at checkout when a plan uses region-based pricing. 1 = same as base.
            </p>
          </div>
          <div>
            <Label className="text-xs">Members</Label>
            <div className="mt-2 max-h-56 overflow-y-auto rounded-md border p-2 space-y-1">
              {nodes.map((n) => (
                <label
                  key={n.id}
                  className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-muted/40"
                >
                  <Checkbox checked={members.includes(n.id)} onCheckedChange={() => toggle(n.id)} />
                  <span className="text-lg leading-none">
                    <CountryFlag code={n.country} />
                  </span>
                  <span className="mono text-caption">{n.id}</span>
                </label>
              ))}
              {nodes.length === 0 && (
                <p className="text-xs text-muted-foreground">No nodes registered.</p>
              )}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit}>{editing ? "Save" : "Create"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function exportCsv(rows: { key: string; label: string; total: number; nodeCount: number }[]) {
  const header = "month,label,total_usd,nodes";
  const body = rows
    .map((r) => `${r.key},${r.label},${r.total.toFixed(2)},${r.nodeCount}`)
    .join("\n");
  const blob = new Blob([`${header}\n${body}`], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `infra-cost-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast.success("CSV exported", { important: true });
}
