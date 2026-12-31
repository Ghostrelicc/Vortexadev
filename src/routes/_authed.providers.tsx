import { CountryFlag } from "@/components/ui/country-flag";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, Trash2, Wallet, ExternalLink, Server as ServerIcon, Link2, X, DollarSign } from "lucide-react";
import { toast } from "@/lib/toast";
import { StatCard } from "@/components/patterns/stat-card";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";
import { PageBody, PageHeader, GRID_3 } from "@/components/patterns/page";

import { listNodes, patchNode, cityLabel, type NodeRow } from "@/lib/nodes-store";
import {
  listProviders, saveProvider, deleteProvider, providerId as newProviderId, planId as newPlanId,
  fallbackLogo, fallbackLogoAlt, planSpecSummary, monthlyCostForNode, currentMonthTotal, allTimeSpent, historyByMonth,
  type InfraProvider, type InfraPlan, type BillingCycle,
} from "@/lib/infra-providers-store";

function ProviderLogo({ provider, size = 32 }: { provider: Pick<InfraProvider, "name" | "url" | "logoUrl">; size?: number }) {
  const sources = [...new Set([provider.logoUrl, fallbackLogo(provider.url), fallbackLogoAlt(provider.url)].filter(Boolean))];
  const [failed, setFailed] = useState(0);
  useEffect(() => { setFailed(0); }, [provider.url, provider.logoUrl]);
  const src = sources[failed];
  if (!src) {
    const initials = provider.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";
    return (
      <div
        className="flex items-center justify-center rounded-md bg-primary/10 font-display text-xs font-semibold text-foreground ring-1 ring-border/50"
        style={{ height: size, width: size }}
      >{initials}</div>
    );
  }
  return (
    <img
      src={src} alt={provider.name} referrerPolicy="no-referrer"
      className="rounded-md bg-background object-contain ring-1 ring-border/50"
      style={{ height: size, width: size }}
      onError={() => setFailed((index) => index + 1)}
    />
  );
}

export const Route = createFileRoute("/_authed/providers")({
  head: () => ({
    meta: [
{ title: "Provider costs — ReignovaX VPN" },
{ name: "description", content: "Track infrastructure providers, plans and monthly VPS spend attributed per node." },
{ property: "og:title", content: "Provider costs — ReignovaX VPN" },
{ property: "og:description", content: "Track infrastructure providers, plans and monthly VPS spend attributed per node." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
],
  }),
  component: ProvidersPage,
});

function ProvidersPage() {
  const [providers, setProviders] = useState<InfraProvider[]>([]);
  const [rows, setRows] = useState<NodeRow[]>([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<InfraProvider | null>(null);
  const [detachTarget, setDetachTarget] = useState<NodeRow | null>(null);

  const refresh = () => {
    setProviders(listProviders());
    setRows(listNodes());
  };
  useEffect(() => { refresh(); }, []);

  const thisMonth = useMemo(() => currentMonthTotal(rows), [rows, providers]);
  const allTime = useMemo(() => allTimeSpent(rows), [rows, providers]);
  const history = useMemo(() => historyByMonth(rows, 12), [rows, providers]);

  const confirmDetach = (clearStats: boolean) => {
    if (!detachTarget) return;
    patchNode(detachTarget.id, {
      providerId: undefined,
      providerPlanId: undefined,
      ...(clearStats ? { billingStartAt: undefined } : {}),
    }, { adminEdit: true });
    setDetachTarget(null);
    refresh();
    toast.success(clearStats ? `Detached ${detachTarget.id} · stats cleared` : `Detached ${detachTarget.id} · history kept`, { important: true });
  };


  return (
    <PageBody>
      <PageHeader
        title="Provider costs"
        description={<>Which VPS provider hosts each node and what it costs you. Linked from{" "}
          <Link to="/infrastructure" className="underline underline-offset-2">Infrastructure</Link> and{" "}
          <Link to="/nodes" className="underline underline-offset-2">Node management</Link>.</>}
        actions={
          <Button size="sm" onClick={() => { setEditing(null); setOpen(true); }}>
            <Plus className="mr-1.5 h-3.5 w-3.5" /> New provider
          </Button>
        }
      />

      <div className={GRID_3}>
        <StatCard icon={DollarSign} label="This month" value={`$${thisMonth.toFixed(2)}`} tone="info" />
        <StatCard icon={DollarSign} label="Projected / yr" value={`$${(thisMonth * 12).toFixed(2)}`} tone="warning" />
        <StatCard icon={DollarSign} label="All-time spent" value={`$${allTime.toFixed(2)}`} tone="primary" />
      </div>

      <Card className="p-0 overflow-hidden">
        <CardHeaderRow
          icon={Wallet}
          title="Providers"
          subtitle={<span className="text-caption text-muted-foreground">Add the providers you rent from, define their plans, and attach nodes to attribute cost.</span>}
        />

        <div className="space-y-3 p-4">
          {providers.map((p) => {
            const owned = rows.filter((n) => n.providerId === p.id);
            const monthly = owned.reduce((a, n) => a + monthlyCostForNode(n, providers), 0);
            return (
              <div key={p.id} className="rounded-lg border border-border/50 bg-background/40 px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <ProviderLogo provider={p} size={36} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-display truncate">{p.name}</span>
                        {p.url && (
                          <a href={p.url} target="_blank" rel="noopener" className="text-muted-foreground hover:text-foreground">
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {p.plans.length} plan{p.plans.length === 1 ? "" : "s"} · {owned.length} node{owned.length === 1 ? "" : "s"} assigned
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge className="mono border border-primary/40 bg-primary/10 text-primary ring-0">${monthly.toFixed(2)}/mo</Badge>
                    <Button size="sm" variant="ghost" onClick={() => { setEditing(p); setOpen(true); }}>Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => {
                      if (owned.length) { toast.error(`Detach ${owned.length} node${owned.length === 1 ? "" : "s"} first`); return; }
                      deleteProvider(p.id); refresh(); toast.success("Provider removed", { important: true });
                    }}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {p.plans.length > 0 && (
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {p.plans.map((pl) => {
                      const planNodes = owned.filter((n) => n.providerPlanId === pl.id);
                      const specs = planSpecSummary(pl);
                      return (
                        <div key={pl.id} className="rounded-md border border-border/40 bg-background/60 p-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-display text-sm truncate">{pl.name || "Unnamed plan"}</div>
                              {specs && <div className="mono text-micro text-muted-foreground">{specs}</div>}
                            </div>
                            <Badge variant="outline" className="mono text-micro shrink-0">
                              ${pl.priceUsd}/{pl.cycle === "yearly" ? "yr" : "mo"}
                            </Badge>
                          </div>
                          {planNodes.length > 0 ? (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {planNodes.map((n) => (
                                <span key={n.id} className="inline-flex items-center gap-0.5">
                                  <Link to="/nodes/$id" params={{ id: n.id }}>
                                    <Badge variant="outline" className="mono text-micro">
                                      <ServerIcon className="mr-1 h-3 w-3" />
                                      <CountryFlag code={n.country} /> {n.id}
                                    </Badge>
                                  </Link>
                                  <button
                                    title="Detach from plan"
                                    onClick={() => setDetachTarget(n)}
                                    className="rounded p-0.5 text-muted-foreground hover:bg-destructive/20 hover:text-destructive"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>

                                </span>
                              ))}
                            </div>
                          ) : (
                            <div className="mt-2 text-micro text-muted-foreground">No nodes on this plan</div>
                          )}
                          <AttachNodePicker
                            rows={rows}
                            providerId={p.id}
                            planId={pl.id}
                            onAttached={refresh}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
                {p.plans.length === 0 && (
                  <AttachNodePicker
                    rows={rows}
                    providerId={p.id}
                    planId=""
                    onAttached={refresh}
                    placeholder="Attach existing node…"
                  />
                )}
              </div>
            );
          })}
          {providers.length === 0 && (
            <EmptyState inset icon={Wallet} title="No providers yet" description="Add one to start attributing VPS cost." />
          )}
        </div>
      </Card>

      <Card className="p-0 overflow-hidden">
        <CardHeaderRow
          title="Last 12 months"
          subtitle={<span className="text-caption text-muted-foreground">Rolling spend across every provider.</span>}
          meta={<Button size="sm" variant="ghost" onClick={() => exportCsv(history)}>Export CSV</Button>}
        />
        <div className="space-y-1.5 p-4">
          {history.map((m) => {
            const max = Math.max(1, ...history.map((x) => x.total));
            const pct = Math.round((m.total / max) * 100);
            return (
              <div key={m.key} className="flex items-center gap-3">
                <span className="w-24 mono text-xs text-muted-foreground">{m.label}</span>
                <div className="relative h-6 flex-1 overflow-hidden rounded-md bg-muted/40">
                  <div
                    className="absolute inset-y-0 left-0 rounded-md bg-primary ring-1 ring-primary/30"
                    style={{ width: `${pct}%` }}
                  />
                  <span className="absolute inset-0 flex items-center justify-end px-2 text-xs mono">${m.total.toFixed(2)}</span>
                </div>
                <span className="w-20 text-right text-xs text-muted-foreground">{m.nodeCount} node{m.nodeCount === 1 ? "" : "s"}</span>
              </div>
            );
          })}
        </div>
      </Card>

      <ProviderDialog open={open} onOpenChange={setOpen} editing={editing} onSaved={refresh} />

      <Dialog open={!!detachTarget} onOpenChange={(v) => { if (!v) setDetachTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Detach {detachTarget?.id} from plan?</DialogTitle>
            <DialogDescription>
              This removes the node's monthly cost from every total. You can also wipe its billing-start marker so it no longer contributes to all-time spend or the 12-month history if you reattach it later.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="ghost" onClick={() => setDetachTarget(null)}>Cancel</Button>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => confirmDetach(false)}>Keep history</Button>
              <Button variant="destructive" onClick={() => confirmDetach(true)}>Detach & clear stats</Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageBody>
  );
}


function exportCsv(rows: { key: string; label: string; total: number; nodeCount: number }[]) {
  const header = "month,label,total_usd,nodes";
  const body = rows.map((r) => `${r.key},${r.label},${r.total.toFixed(2)},${r.nodeCount}`).join("\n");
  const blob = new Blob([`${header}\n${body}`], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `infra-cost-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  URL.revokeObjectURL(url);
  toast.success("CSV exported", { important: true });
}

function ProviderDialog({ open, onOpenChange, editing, onSaved }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing: InfraProvider | null;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [plans, setPlans] = useState<InfraPlan[]>([]);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [existingNodes, setExistingNodes] = useState<NodeRow[]>([]);

  useEffect(() => {
    if (!open) return;
    setExistingNodes(listNodes());
    setName(editing?.name ?? "");
    setUrl(editing?.url ?? "");
    setLogoUrl(editing?.logoUrl ?? "");
    setNotes(editing?.notes ?? "");
    setPlans(editing?.plans ?? []);
    setAssignments({});
  }, [open, editing]);

  const addPlan = () => setPlans((s) => [...s, { id: newPlanId("plan"), name: "", priceUsd: 0, cycle: "monthly" }]);
  const updatePlan = (id: string, patch: Partial<InfraPlan>) =>
    setPlans((s) => s.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const removePlan = (id: string) => {
    if (existingNodes.some((node) => node.providerId === editing?.id && node.providerPlanId === id)) {
      toast.error("Move or detach the nodes on this plan before deleting it.");
      return;
    }
    setPlans((current) => current.filter((plan) => plan.id !== id));
    setAssignments((current) => Object.fromEntries(Object.entries(current).filter(([, planId]) => planId !== id)));
  };

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) { toast.error("Name required"); return; }
    for (const p of plans) {
      if (!p.name.trim()) { toast.error("Every plan needs a name"); return; }
      if (p.priceUsd < 0) { toast.error("Price must be ≥ 0"); return; }
    }
    const row: InfraProvider = {
      id: editing?.id ?? newProviderId(trimmed),
      name: trimmed,
      url: url.trim(),
      logoUrl: logoUrl.trim(),
      notes: notes.trim(),
      plans,
      createdAt: editing?.createdAt ?? Date.now(),
    };
    const currentNodes = new Map(listNodes().map((node) => [node.uuid || node.id, node]));
    const moves = Object.entries(assignments).flatMap(([nodeKey, planId]) => {
      const node = currentNodes.get(nodeKey);
      return node && (planId === "without-plan" || plans.some((plan) => plan.id === planId))
        ? [{ node, planId: planId === "without-plan" ? undefined : planId }] : [];
    });
    if (moves.length !== Object.keys(assignments).length) {
      toast.error("A selected node or plan changed. Check the assignments and try again.");
      return;
    }
    saveProvider(row);
    for (const { node, planId } of moves) {
      patchNode(node.id, { providerId: row.id, providerPlanId: planId, billingStartAt: node.billingStartAt ?? Date.now() }, { adminEdit: true });
    }
    onSaved();
    onOpenChange(false);
    toast.success(editing ? "Provider updated" : "Provider added", { important: true });
  };

  const preview = logoUrl.trim() || (url.trim() ? fallbackLogo(url.trim()) : "");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader><DialogTitle>{editing ? "Edit provider" : "New infrastructure provider"}</DialogTitle></DialogHeader>
        <div className="grid max-h-[65vh] gap-3 overflow-y-auto pr-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label className="text-xs">Provider name</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Hetzner" />
            </div>
            <div>
              <Label className="text-xs">Website URL</Label>
              <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hetzner.com" className="mono" />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] items-end">
            <div>
              <Label className="text-xs">Logo URL <span className="text-muted-foreground">(optional — uses the website favicon by default)</span></Label>
              <Input value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} placeholder="https://…/logo.png" className="mono" />
            </div>
            {preview && <ProviderLogo provider={{ name: name || "?", url, logoUrl: preview }} size={40} />}
          </div>
          <div>
            <Label className="text-xs">Notes</Label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="account owner, billing email…" />
          </div>

          <div className="rounded-lg border border-border/50 bg-background/40 p-3">
            <div className="flex items-center justify-between">
              <div className="text-caption font-medium text-muted-foreground">Plans</div>
              <Button size="sm" variant="secondary" onClick={addPlan}>
                <Plus className="mr-1 h-3 w-3" /> Add plan
              </Button>
            </div>
            <div className="mt-2 space-y-3">
              {plans.map((p) => (
                <div key={p.id} className="rounded-md border border-border/40 bg-background/50 p-2.5 space-y-2">
                  <div className="grid gap-2 sm:grid-cols-[1fr_100px_110px_auto] items-center">
                    <Input value={p.name} onChange={(e) => updatePlan(p.id, { name: e.target.value })} placeholder="CX22" />
                    <NumberField value={p.priceUsd} onChange={(e) => updatePlan(p.id, { priceUsd: Number(e.target.value) || 0 })} min={0} step={0.5} />
                    <Select value={p.cycle} onValueChange={(v) => updatePlan(p.id, { cycle: v as BillingCycle })}>
                      <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="monthly">/ month</SelectItem>
                        <SelectItem value="yearly">/ year</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button size="sm" variant="ghost" onClick={() => removePlan(p.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-4">
                    <div>
                      <Label className="text-micro font-medium text-muted-foreground">vCPU</Label>
                      <NumberField value={p.cores ?? 0} onChange={(e) => updatePlan(p.id, { cores: Number(e.target.value) || 0 })} min={0} step={1} />
                    </div>
                    <div>
                      <Label className="text-micro font-medium text-muted-foreground">RAM (GiB)</Label>
                      <NumberField value={p.ramGb ?? 0} onChange={(e) => updatePlan(p.id, { ramGb: Number(e.target.value) || 0 })} min={0} step={0.5} />
                    </div>
                    <div>
                      <Label className="text-micro font-medium text-muted-foreground">Disk (GB)</Label>
                      <NumberField value={p.diskGb ?? 0} onChange={(e) => updatePlan(p.id, { diskGb: Number(e.target.value) || 0 })} min={0} step={5} />
                    </div>
                    <div>
                      <Label className="text-micro font-medium text-muted-foreground">Bandwidth</Label>
                      <Input value={p.bandwidth ?? ""} onChange={(e) => updatePlan(p.id, { bandwidth: e.target.value })} placeholder="unlimited / 20 TB" />
                    </div>
                  </div>
                </div>
              ))}
              {plans.length === 0 && <p className="text-xs text-muted-foreground">No plans yet. You can still attach existing nodes below.</p>}
            </div>
          </div>
          {existingNodes.length > 0 && (
            <fieldset className="space-y-2 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">Attach existing nodes</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {existingNodes.map((node) => {
                  const nodeKey = node.uuid || node.id;
                  return <div key={nodeKey} className="min-w-0 space-y-1">
                    <Label className="block truncate text-xs" htmlFor={`provider-plan-${nodeKey}`}>{node.tag || node.id}{node.providerId && node.providerId !== editing?.id ? " · Reassign" : ""}</Label>
                    <Select value={assignments[nodeKey] || "unchanged"} onValueChange={(planId) => setAssignments((current) => {
                      const next = { ...current };
                      if (planId === "unchanged") delete next[nodeKey];
                      else next[nodeKey] = planId;
                      return next;
                    })}>
                      <SelectTrigger id={`provider-plan-${nodeKey}`}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unchanged">Keep current assignment</SelectItem>
                        <SelectItem value="without-plan">Assign to this provider without a plan</SelectItem>
                        {plans.map((plan) => <SelectItem key={plan.id} value={plan.id}>{plan.name.trim() || "Unnamed plan"}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>;
                })}
              </div>
            </fieldset>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit}>{editing ? "Save" : "Create"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AttachNodePicker({ rows, providerId, planId, onAttached, placeholder }: {
  rows: NodeRow[];
  providerId: string;
  planId: string;
  onAttached: () => void;
  placeholder?: string;
}) {
  const [pick, setPick] = useState<string>("");
  // Any node not currently on THIS provider+plan is attachable — attaching moves it here.
  const candidates = rows.filter((n) => !(n.providerId === providerId && (n.providerPlanId || "") === (planId || "")));
  if (candidates.length === 0) return null;
  return (
    <div className="mt-2 flex items-center gap-1.5">
      <Link2 className="h-3 w-3 text-muted-foreground" />
      <Select value={pick} onValueChange={setPick}>
        <SelectTrigger className="h-7 flex-1 text-xs">
          <SelectValue placeholder={placeholder ?? "Attach existing node…"} />
        </SelectTrigger>
        <SelectContent>
          {candidates.map((n) => (
            <SelectItem key={n.id} value={n.id} className="text-xs">
              <CountryFlag code={n.country} /> {n.id} · {cityLabel(n.city, n.seq)}
              {n.providerPlanId ? " (reassign)" : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        size="sm"
        variant="outline"
        className="h-7 px-2 text-xs"
        disabled={!pick}
        onClick={() => {
          const node = rows.find((n) => n.id === pick);
          if (!node) return;
          patchNode(node.id, {
            providerId,
            providerPlanId: planId || undefined,
            billingStartAt: node.billingStartAt ?? Date.now(),
          }, { adminEdit: true });
          setPick("");
          onAttached();
          toast.success(`Attached ${node.id}${planId ? " · price updated" : ""}`, { important: true });

        }}
      >
        Attach
      </Button>
    </div>
  );
}
