import { cdnDelivery } from "@/lib/cdn-delivery";
import { CdnAccessPicker } from "@/components/accounts/account-pickers";
import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { optimisticRemove, optimisticPatch, pauseQueries } from "@/lib/optimistic-cache";


import { Plus, Trash2, Pencil, Package, Calendar, Gauge, Users, CircleCheck as CheckIcon, Layers, CircleDollarSign } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { DialogSteps } from "@/components/dialog-steps";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, formatMoney, type Plan, type PlanMode, type Cdn } from "@/lib/api";
import { useNodes } from "@/lib/nodes-store";
import { toast } from "@/lib/toast";
import { PlansSkeleton } from "@/components/skeletons";
import { PageBody, PageHeader, SectionRule } from "@/components/patterns/page";
import { StatCard } from "@/components/patterns/stat-card";
import { EmptyState } from "@/components/patterns/empty-state";

export const Route = createFileRoute("/_authed/plans")({
  head: () => ({ meta: [
{ title: "Plans — ReignovaX VPN" },
{ name: "description", content: "Manage ReignovaX VPN service plans." },
{ property: "og:title", content: "Plans — ReignovaX VPN" },
{ property: "og:description", content: "Manage ReignovaX VPN service plans." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  validateSearch: (s: Record<string, unknown>): { open?: string; new?: "1" } => {
    const out: { open?: string; new?: "1" } = {};
    if (typeof s.open === "string") out.open = s.open;
    if (s.new === "1") out.new = "1";
    return out;
  },
  component: PlansPage,
});


const MODE_LABEL: Record<string, string> = {
  prepaid: "Prepaid (fixed price + duration)",
};

/** A ZIVPN-only plan carries nothing but a duration: the UDP daemon enforces
 *  no quota, no IP limit and no shaping, so those columns/cards are blanked
 *  instead of showing values that are never applied. */
function isZivpnOnlyPlan(p: { protocol?: string | null }): boolean {
  const types = (p.protocol ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return types.length === 1 && types[0] === "zivpn";
}



const TIER_STYLES: Record<string, { label: string; className: string }> = {
  bronze: { label: "Bronze", className: "bg-warning/20 text-warning border-warning/40" },
  silver: { label: "Silver", className: "bg-muted/20 text-muted-foreground border-border/40" },
  gold:   { label: "Gold",   className: "bg-warning/20 text-warning border-warning/40" },
};

function TierBadge({ tier }: { tier?: string }) {
  const t = (tier || "").toLowerCase();
  const s = TIER_STYLES[t];
  if (!s) return null;
  return <Badge variant="outline" className={s.className}>{s.label}</Badge>;
}

function PlansPage() {
  const { data } = useQuery({ queryKey: ["plans"], queryFn: () => api.plans.list(), staleTime: 30_000, placeholderData: (prev) => prev });
  const [editing, setEditing] = useState<Plan | null>(null);
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState<Plan | null>(null);
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  useEffect(() => {
    if (!search.open || !data) return;
    const found = data.find((p) => p.id === search.open);
    if (found) setViewing(found);
  }, [search.open, data]);
  useEffect(() => {
    if (search.new !== "1") return;
    setEditing(null);
    setOpen(true);
  }, [search.new]);
  const qc = useQueryClient();

  const remove = useMutation({
    // Row disappears on click; the server call reconciles behind it.
    onMutate: async (id: string) => {
      await pauseQueries(qc, ["plans"]);
      return { rollback: optimisticRemove(qc, ["plans"], id) };
    },
    onError: (e: Error, _v, ctx) => { ctx?.rollback?.(); toast.error(e?.message || "Action failed"); },
    mutationFn: (id: string) => api.plans.remove(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["plans"] }); toast.success("Plan deleted", { important: true }); },
  });

  const toggleActive = useMutation({
    onMutate: async (p: Plan) => {
      await pauseQueries(qc, ["plans"]);
      return { rollback: optimisticPatch(qc, ["plans"], p.id, { active: !p.active }) };
    },
    onError: (e: Error, _v, ctx) => { ctx?.rollback?.(); toast.error(e?.message || "Action failed"); },
    mutationFn: (p: Plan) => api.plans.save({ ...p, active: !p.active }),
    onSuccess: (_r, p) => { qc.invalidateQueries({ queryKey: ["plans"] }); toast.success(p.active ? "Purchases disabled" : "Purchases enabled", { important: true }); },
  });

  if (!data) return <PlansSkeleton />;
  const avgPriceCents = data.length
    ? Math.round(data.reduce((sum, p) => sum + Number(p.priceUsdCents ?? p.priceCents ?? 0), 0) / data.length)
    : 0;
  return (
    <PageBody>
      <PageHeader
        icon={Package}
        eyebrow="Revenue catalog"
        title="Plans"
        description="Prepaid plans shown to Telegram users. Users pay via the bot (wallet top-up or direct plan payment)."
        actions={<Button onClick={() => { setEditing(null); setOpen(true); }}><Plus className="mr-1 h-4 w-4" /> New plan</Button>}
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard icon={Layers} label="Catalog" value={data.length} hint="plans configured" />
        <StatCard icon={CheckIcon} label="On sale" value={data.filter(p => p.active && p.nodeIds?.length).length} tone="success" hint="visible in the bot" />
        <StatCard icon={Package} label="Hidden" value={data.filter(p => !p.active).length} tone="info" hint="purchases disabled" />
        <StatCard icon={CircleDollarSign} label="Avg price" value={formatMoney(avgPriceCents)} hint="across the catalog" />
      </div>
      <SectionRule label="Plan catalog" hint={`${data.length} plans`} />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {data.map(p => (
          <Card key={p.id} tone={p.active && p.nodeIds?.length ? "success" : "muted"} className="flex min-w-0 flex-col overflow-hidden">
            <div className="flex items-start justify-between gap-3 p-4">
              <div className="flex min-w-0 items-start gap-3">
              <span aria-hidden className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md bg-[color-mix(in_oklab,var(--tile-tone)_12%,transparent)]">
                <Package className="h-3.5 w-3.5 text-[color:var(--tile-tone)]" />
              </span>
              <div className="min-w-0 space-y-1.5">
                <h2 className="break-words text-title font-semibold tracking-tight">{p.name}</h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  {p.cdnOnly ? (
                    <Badge variant="outline" size="xs">CDN only</Badge>
                  ) : p.protocol ? (
                    <ProtocolBadge protocol={p.protocol} size="xs" />
                  ) : (
                    <Badge variant="outline" size="xs">All protocols</Badge>
                  )}
                  <TierBadge tier={(p as Plan & { tier?: string }).tier} />
                </div>
              </div>
              </div>
              <Badge variant={p.active && p.nodeIds?.length ? "success" : "outline"} size="xs">
                {!p.active ? "Hidden" : p.nodeIds?.length ? "On sale" : "Needs nodes"}
              </Badge>
            </div>
            <div className="px-4 pb-4"><div className="mono text-[1.45rem] font-semibold leading-none tracking-tight tabular-nums">${((p.priceUsdCents ?? p.priceCents ?? 0) / 100).toFixed(2)}</div>{p.pricePkrCents ? <div className="mt-1.5 text-xs text-muted-foreground">₨ {(p.pricePkrCents / 100).toFixed(0)}</div> : null}</div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5 border-y border-border bg-background/25 p-4 text-caption">
              <div><dt className="flex items-center gap-1.5 text-muted-foreground"><Calendar className="size-3.5" />Duration</dt><dd className="mt-1.5 font-medium">{p.durationDays ? `${p.durationDays} days` : "—"}</dd></div>
              <div><dt className="text-muted-foreground">Data allowance</dt><dd className="mt-1.5 font-medium">{isZivpnOnlyPlan(p) ? "—" : p.quotaGb ? `${p.quotaGb} GB` : "Unlimited"}</dd></div>
              <div><dt className="flex items-center gap-1.5 text-muted-foreground"><Gauge className="size-3.5" />Download / upload</dt><dd className="mt-1.5 break-words font-medium">{isZivpnOnlyPlan(p) ? "—" : `${p.speedDnKbps ? (p.speedDnKbps / 1000).toLocaleString() : "∞"} / ${p.speedUpKbps ? (p.speedUpKbps / 1000).toLocaleString() : "∞"} Mbps`}</dd></div>
              <div><dt className="flex items-center gap-1.5 text-muted-foreground"><Users className="size-3.5" />IP limit</dt><dd className="mt-1.5 font-medium">{isZivpnOnlyPlan(p) ? "—" : p.ipLimit || "Unlimited"}</dd></div>
            <div><dt className="text-muted-foreground">Delivery nodes</dt><dd className="mt-1.5 font-medium">{p.nodeIds?.length || 0} selected</dd></div>
            </dl>
            <div className="mt-auto flex flex-wrap items-center gap-2 p-4"><Switch aria-label={`Offer ${p.name} for sale`} checked={!!p.active} onCheckedChange={() => toggleActive.mutate(p)} disabled={toggleActive.isPending} /><Button variant="ghost" size="sm" className="ml-auto" onClick={() => setViewing(p)}>Details</Button><Button variant="ghost" size="icon-sm" title={`Edit ${p.name}`} onClick={() => { setEditing(p); setOpen(true); }}><Pencil className="size-4" /></Button><Button variant="ghost" size="icon-sm" title={`Delete ${p.name}`} onClick={() => confirm(`Delete ${p.name}?`) && remove.mutate(p.id)}><Trash2 className="size-4 text-destructive" /></Button></div>
          </Card>
        ))}
      </div>
      {data.length === 0 && <EmptyState icon={Package} title="No plans yet" actionLabel="New plan" onAction={() => { setEditing(null); setOpen(true); }} />}

      <PlanDialog key={editing?.id ?? "new"} open={open} onOpenChange={setOpen} initial={editing} />
      <PlanDetailDialog
        plan={viewing}
        onOpenChange={(v) => {
          if (!v) {
            setViewing(null);
            if (search.open) navigate({ search: { open: undefined }, replace: true });
          }
        }}
        onEdit={(p) => { setViewing(null); setEditing(p); setOpen(true); }}
      />


    </PageBody>
  );
}

const BLANK_PLAN: Partial<Plan> = {
  name: "", mode: "prepaid" as PlanMode, priceCents: 500, priceUsdCents: 500, pricePkrCents: 150000,
  durationDays: 30,
  quotaGb: 0, speedUpKbps: 0, speedDnKbps: 0, ipLimit: 2, active: true,
};

function PlanDialog({ open, onOpenChange, initial }: { open: boolean; onOpenChange: (b: boolean) => void; initial: Plan | null }) {
  const [f, setF] = useState<Partial<Plan>>(initial ?? BLANK_PLAN);
  const [step, setStep] = useState(0);
  // The dialog stays mounted, so reopening it (or switching to another plan)
  // used to keep the previous form state — edits made to plan A appeared when
  // editing plan B. Reset the form every time it opens.
  useEffect(() => {
    if (open) {
      setF(initial ?? BLANK_PLAN);
      setStep(0);
    }
  }, [open, initial]);
  const PLAN_STEPS = ["Basics", "Account types"];
  const nodes = useNodes();
  const { data: cdns = [] } = useQuery({ queryKey: ["cdns"], queryFn: () => api.cdns.list(), enabled: open && !!f.cdnOnly });
  const delivery = cdnDelivery(cdns, f.cdnIds ?? [], nodes, f.nodeIds ?? []);
  const missingNodes = !f.cdnOnly && Boolean(f.active && !f.nodeIds?.length);
  const missingCdn = !!f.cdnOnly && !delivery.protocol;
  const missingType = !f.cdnOnly && !f.protocol;
  const planTypes = (f.protocol ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const zivpnOnly = planTypes.length === 1 && planTypes[0] === "zivpn";
  const qc = useQueryClient();
  const save = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: () => {
      const usd = Number(f.priceUsdCents ?? f.priceCents ?? 0);
      const limits = zivpnOnly
        ? { quotaGb: 0, ipLimit: 0, speedUpKbps: 0, speedDnKbps: 0 }
        : {};
      return api.plans.save({ ...initial, ...f, ...limits, ...(f.cdnOnly ? { nodeIds: delivery.selected.map(n => n.uuid || n.id) } : {}), priceCents: usd, priceUsdCents: usd });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["plans"] });
      toast.success(initial ? "Plan updated" : "Plan created", { important: true });
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{initial ? "Edit plan" : "New plan"}</DialogTitle></DialogHeader>
        <DialogSteps steps={PLAN_STEPS} current={step} onSelect={setStep}
          errorSteps={[...(!f.name || missingNodes ? [0] : []), ...(missingType || missingCdn ? [1] : [])]} />
        <div className={`grid grid-cols-2 gap-3 ${step === 0 ? "" : "hidden"}`}>
          <div className="col-span-2 space-y-1.5">
            <Label>Name</Label>
            <Input value={f.name ?? ""} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </div>
          {!f.cdnOnly && <div className="col-span-2">
            <PlanNodePicker value={f.nodeIds ?? []} onChange={(nodeIds) => setF({ ...f, nodeIds })} />
            {missingNodes && <p className="mt-2 text-xs text-warning">Select at least one node to offer this plan.</p>}
          </div>}
          <label className="col-span-2 flex items-center justify-between gap-2 rounded-md border p-3 text-sm">
            Offer this plan for sale <Switch checked={!!f.active} onCheckedChange={(active) => setF({ ...f, active })} />
          </label>
          <div className="space-y-1.5">
            <Label>Price USD ($)</Label>
            <NumberField step="0.01" min="0"
              value={((f.priceUsdCents ?? f.priceCents ?? 0)/100).toFixed(2)}
              onChange={(e) => setF({ ...f, priceUsdCents: Math.round((+e.target.value)*100) })} />
          </div>
          <div className="space-y-1.5">
            <Label>Price PKR (₨)</Label>
            <NumberField step="1" min="0"
              value={Math.round((f.pricePkrCents ?? 0)/100)}
              onChange={(e) => setF({ ...f, pricePkrCents: Math.round((+e.target.value)*100) })} />
          </div>
          <div className="space-y-1.5">
            <Label>Duration (days)</Label>
            <NumberField value={f.durationDays ?? 0} onChange={(e) => setF({ ...f, durationDays: +e.target.value })} />
          </div>

          {/* A ZIVPN-only plan has nothing but a duration: the UDP daemon
              enforces no quota, IP limit or shaping, so those inputs are
              hidden (and stored as 0) instead of pretending to apply. */}
          {!zivpnOnly && (
            <>
              <div className="space-y-1.5">
                <Label>Quota GB (0 = ∞)</Label>
                <NumberField value={f.quotaGb ?? 0} onChange={(e) => setF({ ...f, quotaGb: +e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>IP limit</Label>
                <NumberField value={f.ipLimit ?? 2} onChange={(e) => setF({ ...f, ipLimit: +e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Down (Mbps)</Label>
                <NumberField step="0.1" min="0" value={(f.speedDnKbps ?? 0)/1000} onChange={(e) => setF({ ...f, speedDnKbps: Math.round((+e.target.value) * 1000) })} />
              </div>
              <div className="space-y-1.5">
                <Label>Up (Mbps)</Label>
                <NumberField step="0.1" min="0" value={(f.speedUpKbps ?? 0)/1000} onChange={(e) => setF({ ...f, speedUpKbps: Math.round((+e.target.value) * 1000) })} />
              </div>
            </>
          )}
          {zivpnOnly && (
            <p className="col-span-2 rounded-lg border border-border/60 bg-muted/25 p-3 text-xs text-muted-foreground">
              ZIVPN plans only carry a duration — no quota, IP limit or speed
              caps are applied to ZIVPN accounts.
            </p>
          )}
          <div className="col-span-2 flex items-center justify-between rounded-md border p-3">
            <div>
              <Label>Available for purchase</Label>
              <p className="text-xs text-muted-foreground">Turn off to hide from the Telegram bot and stop new purchases immediately. Existing accounts are not affected.</p>
            </div>
            <Switch checked={f.active ?? true} onCheckedChange={(v) => setF({ ...f, active: v })} />
          </div>
        </div>
        <div className={`grid grid-cols-2 gap-3 ${step === 1 ? "" : "hidden"}`}>
          <div className="col-span-2 grid grid-cols-2 gap-2" aria-label="Plan delivery" role="group">
            <Button type="button" size="sm" variant={f.cdnOnly ? "outline" : "default"} aria-pressed={!f.cdnOnly}
              onClick={() => setF({ ...f, cdnOnly: false, protocol: f.cdnOnly ? "" : f.protocol })}>Standard</Button>
            <Button type="button" size="sm" variant={f.cdnOnly ? "default" : "outline"} aria-pressed={!!f.cdnOnly}
              onClick={() => setF({ ...f, cdnOnly: true })}>CDN only</Button>
          </div>
          {f.cdnOnly ? <div className="col-span-2 space-y-3">
            <CdnAccessPicker group="xray" cdnOnly forNewAccount value={f.cdnIds ?? []}
              onChange={cdnIds => setF({ ...f, cdnIds, nodeIds: [] })} />
            {delivery.candidates.length === 1
              ? <p className="rounded-lg border px-3 py-2 text-sm">Assigned to {delivery.candidates[0].tag || delivery.candidates[0].id}</p>
              : f.cdnIds?.length ? <PlanNodePicker value={f.nodeIds ?? []} onChange={nodeIds => setF({ ...f, nodeIds })}
                eligibleIds={delivery.candidates.map(n => n.id)} /> : null}
            {missingCdn && <p className="text-xs text-warning">Choose compatible CDN endpoints and a serving node for each endpoint.</p>}
          </div> : <div className="space-y-1.5 col-span-2">
            <Label>Account types included</Label>
            <div className="flex flex-wrap gap-2">
              {[["ssh","SSH"],["xray","Xray"],["zivpn","ZIVPN"],["wireguard","WireGuard"],["amneziawg","AmneziaWG"],["mtproto","Telegram proxy"]].map(([v,l]) => {
                const parts = (f.protocol ?? "").split(",").map(s => s.trim()).filter(Boolean);
                const on = parts.includes(v);
                return (
                  <Button key={v} type="button" variant={on ? "default" : "outline"} size="sm"
                    onClick={() => {
                      const cur = new Set(parts);
                      if (on) cur.delete(v); else cur.add(v);
                      setF({ ...f, protocol: [...cur].join(",") as Plan["protocol"] });
                    }}
                    className={`px-3 py-1.5 text-xs rounded-full border ${on ? "bg-primary text-primary-foreground border-primary" : "bg-background"}`}>
                    {l}
                  </Button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground"></p>
            {!(f.protocol ?? "").split(",").map(s => s.trim()).filter(Boolean).length && (
              <p className="text-xs text-destructive">Select at least one account type.</p>
            )}
          </div>}

          {!f.cdnOnly && ((f.protocol ?? "").split(",").map(s => s.trim()).filter(Boolean).includes("xray")) && (() => {
            const combos = f.allowedCombos ?? [];
            const maxP = f.maxProtocols ?? 0;
            // Derive current mode from stored fields.
            //  - free   → admin lets the user pick any single combo in the bot
            //  - cherry → admin caps how many combos a user can pick (maxProtocols > 0)
            //  - locked → admin pins the exact combos (no picker)
            const mode: "free" | "locked" | "cherry" =
              f.allowConfigChooser ? "free" : (maxP > 0 ? "cherry" : "locked");
            
            const setMode = (m: "free" | "locked" | "cherry") => {
              if (m === "free") {
                setF({ ...f, allowedCombos: [], allowedTransports: [], allowedXhttpModes: [], maxProtocols: 1, allowConfigChooser: true });
              } else if (m === "locked") {
                setF({ ...f, maxProtocols: 0, allowConfigChooser: false });
              } else {
                setF({ ...f, maxProtocols: Math.max(1, maxP || 1), allowConfigChooser: false });
              }
            };

            return (
              <div className="col-span-2 space-y-3 rounded-md border p-3">
                <div>
                  <Label className="text-xs font-medium text-muted-foreground">Xray config mode</Label>
                  <p className="text-xs text-muted-foreground">How the Xray protocol + transport is chosen for accounts on this plan.</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {([
                    { id: "free",   title: "User decides", desc: "The buyer picks one supported protocol and transport." },
                    { id: "locked", title: "Choose combos for user", desc: "Admin pre-picks exact combos. User gets all of them and cannot change." },
                    { id: "cherry", title: "Set a limit for user", desc: "Admin allows a set of combos, user cherry-picks up to N of them in the bot." },
                  ] as const).map((opt) => {
                    const active = mode === opt.id;
                    return (
                      <button key={opt.id} type="button" onClick={() => setMode(opt.id)}
                        className={`text-left rounded-lg border p-2.5 transition-colors ${active ? "border-primary bg-primary/10" : "border-border/60 bg-background hover:border-border hover:bg-muted/40"}`}>
                        <div className="text-sm font-bold">{opt.title}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">{opt.desc}</div>
                      </button>
                    );
                  })}
                </div>

                {mode === "free" && (
                  <p className="text-xs text-warning">User picks a single Xray combo in the bot — no admin restrictions on which one.</p>
                )}


                {mode !== "free" && (
                  <>
                    <div className="pt-2 border-t space-y-2">
                      <Label className="text-xs font-medium text-muted-foreground">Pinned combos</Label>
                      <p className="text-xs text-muted-foreground -mt-1">Pick the exact protocol + transport pairs allowed on this plan. {mode === "locked" ? "User gets ALL of these — no picker." : `User cherry-picks up to ${Math.max(1, maxP || 1)} of these.`}</p>
                      <div className="space-y-1.5">
                        {["vless","vmess","trojan"].map((proto) => (
                          <div key={proto} className="flex flex-wrap items-center gap-1.5">
                            <span className="mono text-xs font-semibold w-14 text-muted-foreground">{proto}</span>
                            {[["tcp", "TCP TLS"], ["ws", "WebSocket"], ["httpupgrade", "HTTPUpgrade"], ["xhttp", "XHTTP"], ["grpc", "gRPC"],
                              ...(proto === "vless" ? [["reality-tcp", "TCP REALITY"], ["reality-xhttp", "XHTTP REALITY"]] : []),
                            ].map(([t,l]) => {
                              const key = `${proto}:${t}`;
                              const on = (f.allowedCombos ?? []).includes(key);
                              return (
                                <button key={t} type="button"
                                  onClick={() => {
                                    const cur = new Set(f.allowedCombos ?? []);
                                    if (on) cur.delete(key); else cur.add(key);
                                    setF({ ...f, allowedCombos: [...cur] });
                                  }}
                                  className={`px-2.5 py-1 text-xs rounded-full border ${on ? "bg-primary text-primary-foreground border-primary" : "bg-background"}`}>
                                  {l}
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>
                    {(f.allowedCombos ?? []).some((c) => /:(?:reality-)?xhttp$/.test(c)) && (
                      <div className="space-y-2">
                        <Label className="text-xs font-medium text-muted-foreground">XHTTP modes allowed</Label>
                        <div className="flex flex-wrap gap-2">
                          {[["auto","Auto"],["stream-up","Stream-Up"],["stream-one","Stream-One"],["packet-up","Packet-Up"]].map(([v,l]) => {
                            const on = (f.allowedXhttpModes ?? []).includes(v);
                            return (
                              <button key={v} type="button"
                                onClick={() => {
                                  const cur = new Set(f.allowedXhttpModes ?? []);
                                  if (on) cur.delete(v); else cur.add(v);
                                  setF({ ...f, allowedXhttpModes: [...cur] });
                                }}
                                className={`px-3 py-1 text-xs rounded-full border ${on ? "bg-primary text-primary-foreground border-primary" : "bg-background"}`}>
                                {l}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {mode === "cherry" && (() => {
                      const isMulti = (f.maxProtocols ?? 1) > 1;
                      return (
                        <div className="space-y-2">
                          <Label className="text-xs font-medium text-muted-foreground">Selection mode</Label>
                          <div className="grid grid-cols-2 gap-2">
                            <button type="button" onClick={() => setF({ ...f, maxProtocols: 1 })}
                              className={`text-left rounded-lg border p-2.5 transition-colors ${!isMulti ? "border-primary bg-primary/10" : "border-border/60 bg-background hover:border-border hover:bg-muted/40"}`}>
                              <div className="text-sm font-bold">Single</div>
                              <div className="text-xs text-muted-foreground mt-0.5">User picks exactly one combo from the allowed set.</div>
                            </button>
                            <button type="button" onClick={() => setF({ ...f, maxProtocols: Math.max(2, f.maxProtocols || 2) })}
                              className={`text-left rounded-lg border p-2.5 transition-colors ${isMulti ? "border-primary bg-primary/10" : "border-border/60 bg-background hover:border-border hover:bg-muted/40"}`}>
                              <div className="text-sm font-bold">Multi</div>
                              <div className="text-xs text-muted-foreground mt-0.5">User picks up to N combos — all are added to the account.</div>
                            </button>
                          </div>
                          {isMulti && (
                            <div>
                              <Label className="text-xs font-medium text-muted-foreground">Max combos user can pick</Label>
                              <p className="text-xs text-muted-foreground">Upper cap on how many pinned combos the user can select (2-10).</p>
                              <NumberField min={2} max={10} className="mt-1 w-32"
                                value={f.maxProtocols ?? 2}
                                onChange={(e) => setF({ ...f, maxProtocols: Math.max(2, Number(e.target.value) || 2) })} />
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </>
                )}
              </div>
            );
          })()}

          {(() => {
            const types = (f.protocol ?? "").split(",").map(s => s.trim()).filter(Boolean);
            if (f.cdnOnly || (!types.includes("ssh") && !types.includes("xray"))) return null;
            return (
              <div className="col-span-2">
                <PlanCdnPicker
                  types={types as ("ssh" | "xray")[]}
                  value={f.cdnIds ?? []}
                  onChange={(ids) => setF({ ...f, cdnIds: ids })}
                />
              </div>
            );
          })()}
          {(f.cdnOnly || planTypes.includes("xray")) && (
            <div className="col-span-2 flex items-center justify-between rounded-md border p-3">
              <div>
                <Label>Show raw connection strings</Label>
                <p className="text-xs text-muted-foreground">Default for accounts created from this plan. Users can view/copy individual configs from the subscription URL in a browser.</p>
              </div>
              <Switch checked={!!f.showRaw} onCheckedChange={(v) => setF({ ...f, showRaw: v })} />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {step > 0 && <Button variant="outline" onClick={() => setStep(step - 1)}>Back</Button>}
          {step < PLAN_STEPS.length - 1 && <Button variant={initial ? "outline" : "default"} onClick={() => setStep(step + 1)}>Next</Button>}
          {(initial || step === PLAN_STEPS.length - 1) && (
            <Button onClick={() => save.mutate()} disabled={!f.name || missingNodes || missingCdn || missingType || save.isPending}>Save</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PlanNodePicker({ value, onChange, eligibleIds }: { value: string[]; onChange: (ids: string[]) => void; eligibleIds?: string[] }) {
  const nodes = useNodes().filter(node => !eligibleIds || eligibleIds.includes(node.id));
  return (
    <fieldset className="space-y-2 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">Delivery nodes</legend>
      <p className="text-xs text-muted-foreground">Each purchase is delivered to every selected node. Multi-node purchases appear under shared earnings.</p>
      {nodes.length === 0 && <p className="text-sm text-muted-foreground">No nodes are registered.</p>}
      <div className="grid max-h-44 gap-1 overflow-auto sm:grid-cols-2">
        {nodes.map((node) => {
          const id = node.uuid || node.id;
          const selected = value.includes(id) || value.includes(node.id);
          return <label key={id} className="flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
            <input type="checkbox" checked={selected} onChange={() => onChange(selected ? value.filter((ref) => ref !== id && ref !== node.id) : [...value, id])} />
            <span className="truncate">{node.tag || node.id}</span>
          </label>;
        })}
      </div>
    </fieldset>
  );
}

function PlanCdnPicker({ types, value, onChange }: { types: ("ssh" | "xray")[]; value: string[]; onChange: (ids: string[]) => void }) {
  const { data } = useQuery({ queryKey: ["cdns-for-plan"], queryFn: () => api.cdns.list() });
  const matches = (data ?? []).filter((c: Cdn) => {
    const protos = c.protocols ?? [];
    if (!protos.length) return true;
    return protos.some((p) => types.includes(p as "ssh" | "xray"));
  });
  if (!matches.length) return null;
  return (
    <div className="pt-3 border-t space-y-2">
      <Label className="text-xs font-medium text-muted-foreground">Included CDN endpoints</Label>
      <p className="text-xs text-muted-foreground -mt-1">
        Any account provisioned on this plan will automatically have these CDN entries unlocked.
      </p>
      <div className="flex flex-wrap gap-1.5">
        {matches.map((cdn: Cdn) => {
          const on = value.includes(cdn.id);
          const tags = (cdn.protocols ?? []).filter((p) => types.includes(p as any));
          return (
            <button
              key={cdn.id}
              type="button"
              onClick={() => {
                const cur = new Set(value);
                if (on) cur.delete(cdn.id); else cur.add(cdn.id);
                onChange([...cur]);
              }}
              className={`px-2.5 py-1 text-xs rounded-full border inline-flex items-center gap-1.5 ${on ? "bg-primary text-primary-foreground border-primary" : "bg-background"}`}
            >
              <span>{cdn.name || cdn.address || cdn.id}</span>
              {tags.length > 0 && (
                <span className={`text-micro opacity-70`}>
                  {tags.join(" · ")}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PlanDetailDialog({ plan, onOpenChange, onEdit }: { plan: Plan | null; onOpenChange: (v: boolean) => void; onEdit: (p: Plan) => void }) {
  const open = !!plan;
  const { data: accounts } = useQuery({
    queryKey: ["accounts-by-plan", plan?.id],
    queryFn: () => api.accounts.list(),
    enabled: open,
  });
  const { data: logs } = useQuery({
    queryKey: ["plan-logs", plan?.id],
    queryFn: () => api.logs.list(undefined, 500),
    enabled: open,
  });

  if (!plan) return null;
  const linked = (accounts ?? []).filter((a) => (a as { planId?: string }).planId === plan.id);
  const planLogs = (logs ?? []).filter((l) => {
    const hay = `${l.target ?? ""} ${l.message ?? ""} ${l.action ?? ""}`.toLowerCase();
    return hay.includes(plan.id.toLowerCase()) || (plan.name && hay.includes(plan.name.toLowerCase()));
  });

  const active = linked.filter((a) => (a as { status?: string }).status === "active").length;
  const expired = linked.filter((a) => (a as { status?: string }).status === "expired").length;
  const suspended = linked.filter((a) => (a as { status?: string }).status === "suspended").length;
  const usd = ((plan.priceUsdCents ?? plan.priceCents ?? 0) / 100).toFixed(2);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <span>{plan.name}</span>
            <Badge variant="outline" className="mono text-xs">{plan.protocol || "any"}</Badge>
            <Badge variant={plan.active ? "secondary" : "outline"}>{plan.active ? "active" : "inactive"}</Badge>
            <TierBadge tier={(plan as { tier?: string }).tier} />
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-2.5 text-sm md:grid-cols-4">
          <div className="tone-primary stat-tile p-3.5"><div className="flex items-center gap-1.5"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[color:var(--tile-tone)]" /><div className="stat-label">Price</div></div><div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-foreground">${usd}{plan.pricePkrCents ? ` · ₨ ${(plan.pricePkrCents/100).toFixed(0)}` : ""}</div></div>
          <div className="tone-info stat-tile p-3.5"><div className="flex items-center gap-1.5"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[color:var(--tile-tone)]" /><div className="stat-label">Duration</div></div><div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-foreground">{plan.durationDays ? `${plan.durationDays} days` : "—"}</div></div>
          {!isZivpnOnlyPlan(plan) && (
            <>
              <div className="tone-warning stat-tile p-3.5"><div className="flex items-center gap-1.5"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[color:var(--tile-tone)]" /><div className="stat-label">Quota</div></div><div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-foreground">{plan.quotaGb ? `${plan.quotaGb} GB` : "Unlimited"}</div></div>
              <div className="tone-success stat-tile p-3.5"><div className="flex items-center gap-1.5"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[color:var(--tile-tone)]" /><div className="stat-label">IP limit</div></div><div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-foreground">{plan.ipLimit}</div></div>
              <div className="tone-primary stat-tile p-3.5"><div className="flex items-center gap-1.5"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[color:var(--tile-tone)]" /><div className="stat-label">Speed ↓/↑</div></div><div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-foreground">{plan.speedDnKbps ? `${(plan.speedDnKbps/1000).toFixed(0)}` : "∞"} / {plan.speedUpKbps ? `${(plan.speedUpKbps/1000).toFixed(0)}` : "∞"} Mbps</div></div>
            </>
          )}

          <div className="tone-info stat-tile p-3.5"><div className="flex items-center gap-1.5"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[color:var(--tile-tone)]" /><div className="stat-label">Mode</div></div><div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-foreground">{MODE_LABEL[plan.mode] ?? plan.mode}</div></div>
          <div className="tone-primary stat-tile p-3.5"><div className="flex items-center gap-1.5"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[color:var(--tile-tone)]" /><div className="stat-label">Linked accounts</div></div><div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-foreground">{linked.length}</div></div>
          <div className="tone-success stat-tile p-3.5"><div className="flex items-center gap-1.5"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-[color:var(--tile-tone)]" /><div className="stat-label">Active / Expired / Suspended</div></div><div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-foreground"><span className="text-success">{active}</span> / <span className="text-warning">{expired}</span> / <span className="text-destructive">{suspended}</span></div></div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">Linked accounts ({linked.length})</div>
          <div className="rounded-md border max-h-64 overflow-y-auto">
            {linked.length === 0 ? (
              <div className="p-4 text-sm text-muted-foreground text-center">No accounts on this plan yet.</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Protocol</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Expires</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {linked.map((a) => {
                    const ax = a as { id: string; username?: string; telegramId?: string; protocol?: string; status?: string; expiresAt?: string };
                    return (
                      <TableRow key={ax.id}>
                        <TableCell className="text-xs">
                          <Link to="/accounts/$id" params={{ id: ax.id }} className="underline hover:text-primary">{ax.username || ax.id}</Link>
                          {ax.telegramId ? (
                            <Link to="/users" search={{ tg: ax.telegramId }} className="ml-1 text-muted-foreground hover:text-primary hover:underline">· TG {ax.telegramId}</Link>
                          ) : null}
                        </TableCell>

                        <TableCell><ProtocolBadge protocol={ax.protocol} size="xs" /></TableCell>
                        <TableCell><Badge variant="outline" className="text-xs">{ax.status || "—"}</Badge></TableCell>
                        <TableCell className="text-xs">{ax.expiresAt ? new Date(ax.expiresAt).toLocaleDateString() : "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">Recent activity ({planLogs.length})</div>
          <div className="rounded-md border max-h-64 overflow-y-auto divide-y">
            {planLogs.length === 0 ? (
              <div className="p-4 text-sm text-muted-foreground text-center">No log entries reference this plan.</div>
            ) : planLogs.slice(0, 100).map((l) => (
              <div key={l.id} className="p-2 text-xs flex items-start gap-2">
                <Badge variant="outline" className="text-micro shrink-0">{l.level}</Badge>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>{new Date(l.ts).toLocaleString()}</span>
                    <span>·</span>
                    <span>{l.type}</span>
                    {l.actor ? <><span>·</span><span>{l.actor}</span></> : null}
                    <span>·</span>
                    <span>{l.action}</span>
                  </div>
                  <div className="truncate">{l.message}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          <Button onClick={() => onEdit(plan)}><Pencil className="h-4 w-4 mr-1" /> Edit plan</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

