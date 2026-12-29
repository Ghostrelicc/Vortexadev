import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  Share2, Users, Trophy, Coins, Power, Search, RefreshCw, ExternalLink,
  Gift, ShoppingBag, Sparkles, ShieldAlert, ArrowUpRight, Plus, X,
} from "lucide-react";

import { api, type BotSettings } from "@/lib/api";
import { PageBody, PageHeader, GRID_4 } from "@/components/patterns/page";
import { StatCard } from "@/components/patterns/stat-card";
import { Textarea } from "@/components/ui/textarea";

import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/_authed/referrals")({
  head: () => ({ meta: [
{ title: "Referrals · ReignovaX VPN" },
{ name: "description", content: "Manage ReignovaX VPN customer referrals." },
{ property: "og:title", content: "Referrals · ReignovaX VPN" },
{ property: "og:description", content: "Manage ReignovaX VPN customer referrals." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: ReferralsPage,
});

function fmt(n: number) { return (n || 0).toLocaleString(); }
function tgLink(tg: string) { return tg ? `https://t.me/${encodeURIComponent(tg)}` : ""; }
function tgUserLink(tgId: string) { return tgId ? `tg://user?id=${encodeURIComponent(tgId)}` : ""; }

function KindBadge({ kind }: { kind: string }) {
  const map: Record<string, { label: string; cls: string; Icon: typeof Gift }> = {
    purchase:        { label: "Purchase",   cls: "bg-success/15 text-success border-success/30", Icon: ShoppingBag },
    trial:           { label: "Trial",      cls: "bg-primary/15 text-primary border-primary/30",              Icon: Sparkles },
    "referee-bonus": { label: "Referee",    cls: "bg-primary/15 text-primary border-primary/30",  Icon: Gift },
    admin:           { label: "Admin",      cls: "bg-warning/15 text-warning border-warning/30",        Icon: ShieldAlert },
    other:           { label: "Other",      cls: "bg-muted text-muted-foreground",                             Icon: Coins },
  };
  const s = map[kind] || map.other;
  const I = s.Icon;
  return (
    <span className={`mono inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${s.cls}`}>
      <I className="h-3 w-3" />{s.label}
    </span>
  );
}

function ReferralsPage() {
  const qc = useQueryClient();
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["referrals-overview"],
    queryFn: () => api.referrals.overview(1000),
    staleTime: 30_000,
    refetchInterval: 12_000,
    placeholderData: (prev) => prev,
  });

  const programKey = ["referral-program"];
  const program = useQuery({
    queryKey: programKey,
    queryFn: api.referrals.program,
  });

  const actualLoading = isLoading && !qc.getQueryData(["referrals-overview"]);




  const [q, setQ] = useState("");
  const [tab, setTab] = useState<"logs" | "referrers">("logs");
  const [selectedRefer, setSelectedRefer] = useState<string | null>(null);

  // Local editable settings
  const [form, setForm] = useState<{
    pointsPerReferrer: number; pointsPerReferee: number;
    pointsOnTrial: number; pointsPerSignup: number; pointsPerUnit: number;
    maxPointsPerUser: number; maxReferralsPerUser: number; pkrPerUsd: number;
  } | null>(null);

  const settings = form ?? (data?.settings ? {
    pointsPerReferrer: data.settings.pointsPerReferrer,
    pointsPerReferee: data.settings.pointsPerReferee,
    pointsOnTrial: data.settings.pointsOnTrial,
    pointsPerSignup: data.settings.pointsPerSignup,
    pointsPerUnit: data.settings.pointsPerUnit,
    maxPointsPerUser: data.settings.maxPointsPerUser,
    maxReferralsPerUser: data.settings.maxReferralsPerUser,
    pkrPerUsd: data.settings.pkrPerUsd,
  } : null);

  const save = useMutation({
    mutationFn: async () => {
      if (!settings) return;
      await api.settings.save({
        pointsPerReferrer: settings.pointsPerReferrer,
        pointsPerReferee: settings.pointsPerReferee,
        // pointsOnTrial isn't exposed via settings API; skip until backend adds it
        pointsPerSignup: settings.pointsPerSignup,
        pointsPerUnit: settings.pointsPerUnit,
        maxPointsPerUser: settings.maxPointsPerUser,
        maxReferralsPerUser: settings.maxReferralsPerUser,
        pkrPerUsd: settings.pkrPerUsd,
      });
    },
    onSuccess: () => {
      toast.success("Referral settings saved", { important: true });
      setForm(null);
      qc.invalidateQueries({ queryKey: ["referrals-overview"] });
      qc.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: (e: unknown) => toast.error((e as Error).message || "Failed to save"),
  });

  const toggleEnabled = useMutation({
    mutationFn: api.referrals.setProgram,
    onMutate: () => qc.cancelQueries({ queryKey: programKey }),
    onError: (error: Error) => toast.error(error.message || "Could not save the referral program setting"),
    onSuccess: (saved) => {
      qc.setQueryData(programKey, saved);
      void qc.invalidateQueries({ queryKey: ["referrals-overview"] });
      void qc.invalidateQueries({ queryKey: ["settings"] });
    },
  });
  const programEnabled = program.data?.enabled;

  const filteredLogs = useMemo(() => {
    if (!data) return [];
    const term = q.trim().toLowerCase();
    return data.logs.filter((l: any) => {
      if (selectedRefer && l.referrer?.telegramId !== selectedRefer) return false;
      if (!term) return true;
      const hay = [
        l.referrer?.telegramId ?? "", l.referrer?.telegramName ?? "", l.referrer?.referralCode ?? "",
        l.referee?.telegramId ?? "", l.referee?.telegramName ?? "",
        l.kind, l.reason,
      ].join(" ").toLowerCase();
      return hay.includes(term);
    });
  }, [data, q, selectedRefer]);

  const filteredReferrers = useMemo(() => {
    if (!data) return [];
    const term = q.trim().toLowerCase();
    return data.topReferrers.filter((r) => {
      if (!term) return true;
      return [r.telegramId, r.telegramName, r.referralCode].join(" ").toLowerCase().includes(term);
    });
  }, [data, q]);

  const selectedReferrerName = useMemo(() => {
    if (!selectedRefer || !data) return "";
    const r = data.topReferrers.find((x) => x.telegramId === selectedRefer);
    return r?.telegramName || r?.telegramId || selectedRefer;
  }, [selectedRefer, data]);

  if (actualLoading) {
    return (
      <div className="space-y-6 p-4 lg:p-8">
        <div className="flex items-center justify-between">
          <div className="h-8 w-48 animate-pulse rounded-lg bg-muted/60" />
          <div className="h-9 w-24 animate-pulse rounded-lg bg-muted/60" />
        </div>
        <div className="grid gap-4 md:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-muted/40" />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-xl bg-muted/20" />
      </div>
    );
  }

  const pkrPerUsd = settings?.pkrPerUsd || 280;
  const ppu = settings?.pointsPerUnit || 1;
  const oneUsdPts = Math.round(ppu * pkrPerUsd); // USD acts as base multiplier


  return (
    <PageBody>
      <PageHeader
        icon={Share2}
        title="Referral system"
        description="Reward rules, live tracking, and full referral history."
        actions={
          <>
            <Badge variant="outline" className="mono">
              <span className={`mr-1.5 h-1.5 w-1.5 rounded-full ${programEnabled ? "bg-success" : "bg-muted-foreground"}`} />
              {program.isPending ? "Loading status…" : programEnabled === undefined ? "Status unavailable" : programEnabled ? "Active" : "Disabled"}
            </Badge>
            <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </>
        }
      />

      {/* Stats row */}
      <div className={GRID_4}>
        <StatCard icon={Users} label="Bot users" value={fmt(data?.stats.totalUsers ?? 0)} tone="primary" />
        <StatCard icon={Share2} label="Referred users" value={fmt(data?.stats.totalReferred ?? 0)} tone="info"
          hint={`${fmt(data?.stats.totalReferrers ?? 0)} referrers`} />
        <StatCard icon={Trophy} label="Points paid out" value={fmt(data?.stats.totalPointsPaid ?? 0)} tone="warning"
          hint={`≈ ${(((data?.stats.totalPointsPaid ?? 0) / ppu)).toLocaleString(undefined, { maximumFractionDigits: 0 })} PKR`} />
        <StatCard icon={Coins} label="Points in wallets" value={fmt(data?.stats.totalPointsBalance ?? 0)} tone="success" />
      </div>

      <BotRewardsEditor program={<div className="rounded-lg border border-border/60 bg-background/40">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Power className="h-4 w-4" /> Program settings
              </CardTitle>
              <CardDescription>
                {ppu} pts = 1 PKR · {fmt(oneUsdPts)} pts = 1 USD (1 USD ≈ {pkrPerUsd.toLocaleString(undefined, { maximumFractionDigits: 4 })} PKR)
              </CardDescription>
            </div>
            <div className="flex items-center gap-3 rounded-lg border border-border/60 bg-background/60 px-3 py-2">
              <div className="text-right">
                <div className="text-micro font-medium text-muted-foreground">Program</div>
                <div className="text-sm font-medium">
                  {toggleEnabled.isPending ? "Saving…" : program.isPending ? "Loading…" : programEnabled === undefined ? "Unavailable" : programEnabled ? "Enabled" : "Disabled"}
                </div>
              </div>
              <Switch
                aria-label="Referral program enabled"
                checked={programEnabled === true}
                disabled={programEnabled === undefined || toggleEnabled.isPending}
                onCheckedChange={(next) => toggleEnabled.mutate(next)}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <NumField label="Points per PKR"
            value={settings?.pointsPerUnit ?? 1} onChange={(n) => setForm({ ...(settings as NonNullable<typeof settings>), pointsPerUnit: Math.max(1, n) })} />

          <NumField label="PKR per 1 USD" step="0.0001" value={settings?.pkrPerUsd ?? 280}
            onChange={(pkrPerUsd) => { if (settings) setForm({ ...settings, pkrPerUsd }); }} />
          <NumField label="Max points / user" hint="0 means unlimited"
            value={settings?.maxPointsPerUser ?? 0} onChange={(n) => setForm({ ...(settings as NonNullable<typeof settings>), maxPointsPerUser: Math.max(0, n) })} />
          <NumField label="Max referrals / user" hint="0 means unlimited"
            value={settings?.maxReferralsPerUser ?? 0} onChange={(n) => setForm({ ...(settings as NonNullable<typeof settings>), maxReferralsPerUser: Math.max(0, n) })} />
          <div className="md:col-span-2 lg:col-span-3 flex items-end justify-end gap-2">
            {form && (
              <Button variant="ghost" onClick={() => setForm(null)}>Discard</Button>
            )}
            <Button onClick={() => save.mutate()} disabled={!form || form.pkrPerUsd <= 0 || save.isPending}>
              {save.isPending ? "Saving…" : "Save settings"}
            </Button>
          </div>
        </CardContent>
      </div>} />


      {/* Search + tabs */}
      <Card className="border-border/60 bg-card/70 backdrop-blur">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center gap-3">
            <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
              <TabsList>
                <TabsTrigger value="logs">Log ({fmt(data?.logs.length ?? 0)})</TabsTrigger>
                <TabsTrigger value="referrers">Top referrers ({fmt(data?.topReferrers.length ?? 0)})</TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="ml-auto flex items-center gap-2">
              {selectedRefer && (
                <Badge variant="outline" className="mono gap-1">
                  Filtered by: {selectedReferrerName}
                  <button className="ml-1 hover:text-destructive" onClick={() => setSelectedRefer(null)}>✕</button>
                </Badge>
              )}
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, id, code…" className="h-9 w-56 pl-7" />
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {actualLoading ? (
            <div className="py-16 text-center text-sm text-muted-foreground">Loading…</div>
          ) : tab === "logs" ? (
            <LogTable rows={filteredLogs} onSelectReferrer={setSelectedRefer} />
          ) : (
            <ReferrersTable rows={filteredReferrers} onOpen={(id) => { setSelectedRefer(id); setTab("logs"); }} />
          )}
        </CardContent>
      </Card>

      <ReferredDialog
        open={!!selectedRefer && tab === "referrers"}
        onOpenChange={(o) => { if (!o) setSelectedRefer(null); }}
        referrer={selectedRefer}
        name={selectedReferrerName}
        list={selectedRefer ? (data?.referredBy[selectedRefer] ?? []) : []}
      />
    </PageBody>
  );
}


function NumField({ label, hint, value, onChange, step }: {
  label: string; hint?: string; value: number; onChange: (n: number) => void; step?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      <NumberField min={0} step={step} value={value} onChange={(e) => onChange(Number(e.target.value) || 0)} className="h-9" />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function UserCell({ tgId, name, code }: { tgId: string; name?: string; code?: string }) {
  const label = name || tgId || "—";
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5">
        <span className="truncate text-sm font-medium">{label}</span>
        {tgId && (
          <a href={tgUserLink(tgId)} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-primary" title="Open in Telegram">
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
        {name && (
          <a href={tgLink(name)} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-primary" title={`@${name}`}>
            <ArrowUpRight className="h-3 w-3" />
          </a>
        )}
      </div>
      <div className="mono text-xs text-muted-foreground">
        {tgId ? `id ${tgId}` : ""}{code ? ` · ${code}` : ""}
      </div>
    </div>
  );
}

function LogTable({ rows, onSelectReferrer }: {
  rows: NonNullable<ReturnType<typeof useReferralOverview>>["logs"];
  onSelectReferrer: (id: string) => void;
}) {
  if (!rows.length) {
    return <div className="py-12 text-center text-sm text-muted-foreground">No referral rewards recorded yet.</div>;
  }
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-40">When</TableHead>
            <TableHead>Referrer</TableHead>
            <TableHead>Referee</TableHead>
            <TableHead>Type</TableHead>
            <TableHead className="text-right">Points</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((l) => {
            const when = new Date(l.ts);
            return (
              <TableRow key={l.id} className="hover:bg-muted/40">
                <TableCell className="mono text-xs">
                  <div>{when.toLocaleDateString()}</div>
                  <div className="text-muted-foreground">{when.toLocaleTimeString()}</div>
                </TableCell>
                <TableCell>
                  {l.referrer?.telegramId ? (
                    <button className="text-left" onClick={() => onSelectReferrer(l.referrer.telegramId)}>
                      <UserCell tgId={l.referrer.telegramId} name={l.referrer.telegramName} code={l.referrer.referralCode} />
                    </button>
                  ) : (
                    <span className="text-xs text-muted-foreground">Unknown referrer</span>
                  )}
                </TableCell>
                <TableCell>
                  {l.referee
                    ? <UserCell tgId={l.referee.telegramId} name={l.referee.telegramName} />
                    : <span className="text-xs text-muted-foreground">{l.reason || "—"}</span>}
                </TableCell>
                <TableCell><KindBadge kind={l.kind} /></TableCell>
                <TableCell className="mono text-right tabular-nums">
                  <span className={l.points > 0 ? "text-success" : "text-muted-foreground"}>
                    {l.points > 0 ? "+" : ""}{l.points}
                  </span>
                  {l.capped && <div className="text-xs text-warning">capped</div>}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function ReferrersTable({ rows, onOpen }: {
  rows: NonNullable<ReturnType<typeof useReferralOverview>>["topReferrers"];
  onOpen: (id: string) => void;
}) {
  if (!rows.length) {
    return <div className="py-12 text-center text-sm text-muted-foreground">Nobody has referred anyone yet.</div>;
  }
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-12">#</TableHead>
            <TableHead>User</TableHead>
            <TableHead className="text-right">Referrals</TableHead>
            <TableHead className="text-right">Points earned</TableHead>
            <TableHead className="text-right">Joined</TableHead>
            <TableHead className="w-24"></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow key={r.telegramId} className="hover:bg-muted/40">
              <TableCell className="mono">
                {i === 0 ? <span className="text-warning">🥇</span>
                  : i === 1 ? <span className="text-primary">🥈</span>
                  : i === 2 ? <span className="text-primary">🥉</span>
                  : <span className="text-muted-foreground">#{i + 1}</span>}
              </TableCell>
              <TableCell><UserCell tgId={r.telegramId} name={r.telegramName} code={r.referralCode} /></TableCell>
              <TableCell className="mono text-right tabular-nums">{fmt(r.referralsCount)}</TableCell>
              <TableCell className="mono text-right tabular-nums text-success">+{fmt(r.pointsEarned)}</TableCell>
              <TableCell className="mono text-right text-xs text-muted-foreground">
                {r.joinedAt ? new Date(r.joinedAt).toLocaleDateString() : "—"}
              </TableCell>
              <TableCell>
                <Button size="sm" variant="outline" onClick={() => onOpen(r.telegramId)}>View</Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ReferredDialog({ open, onOpenChange, referrer, name, list }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  referrer: string | null;
  name: string;
  list: Array<{
    telegramId: string;
    telegramName: string;
    joinedAt: string;
    firstPurchaseAt: string;
    hasConnected?: boolean;
    accounts?: Array<{
      id: string; protocol: string; username: string; status: string;
      expiresAt: string; createdAt: string; usedBytes: number;
      quotaGb: number; connected: boolean;
    }>;
  }>;
}) {
  const fmtBytes = (n: number) => {
    if (!n) return "0 B";
    const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0; let v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(v >= 100 ? 0 : 1)} ${u[i]}`;
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Users referred by {name}</DialogTitle>
          <DialogDescription>
            All users who joined via {referrer ? `id ${referrer}` : "this referrer"}.
            Points are granted when the referred user first <b>connects</b>.
          </DialogDescription>
        </DialogHeader>
        {list.length === 0 ? (
          <div className="py-8 text-center text-sm text-muted-foreground">No referred users yet.</div>
        ) : (
          <div className="max-h-[65vh] space-y-3 overflow-y-auto pr-1">
            {list.map((u) => (
              <div key={u.telegramId} className="rounded-lg border border-border/60 bg-card/60 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <UserCell tgId={u.telegramId} name={u.telegramName} />
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="mono rounded-md border border-border/60 bg-background/60 px-1.5 py-0.5 text-muted-foreground">
                      joined {u.joinedAt ? new Date(u.joinedAt).toLocaleDateString() : "—"}
                    </span>
                    {u.hasConnected ? (
                      <span className="mono rounded-md border border-success/40 bg-success/10 px-1.5 py-0.5 text-success">
                        ✓ connected
                      </span>
                    ) : (
                      <span className="mono rounded-md border border-border/60 bg-background/60 px-1.5 py-0.5 text-muted-foreground">
                        not connected yet
                      </span>
                    )}
                    {u.firstPurchaseAt && (
                      <span className="mono rounded-md border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-warning">
                        rewarded {new Date(u.firstPurchaseAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                </div>
                {u.accounts && u.accounts.length > 0 ? (
                  <div className="mt-2 space-y-1">
                    {u.accounts.map((a) => (
                      <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/40 bg-background/40 px-2 py-1.5 text-xs">
                        <div className="flex items-center gap-2">
                          <ProtocolBadge protocol={a.protocol} size="xs" />
                          <span className="mono">{a.username}</span>
                          <span className={`mono text-xs ${a.status === "active" ? "text-success" : "text-warning"}`}>{a.status}</span>
                        </div>
                        <div className="mono text-xs text-muted-foreground">
                          {fmtBytes(a.usedBytes)} used · {a.connected ? <span className="text-success">active</span> : <span>idle</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="mt-2 text-xs text-muted-foreground">No linked accounts yet.</div>
                )}
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// Type helper — avoids importing ReferralOverview directly for row types.
function useReferralOverview() { return null as unknown as import("@/lib/api").ReferralOverview; }

/* ────────────────────────────────────────────────────────────────────────
   Referral program and rewards — mirrors Bot ▸ Rewards so admins can
   configure the welcome gift and per-referral / milestone rewards
   directly from the Referrals page.
   ──────────────────────────────────────────────────────────────────────── */
type WBonus = NonNullable<BotSettings["welcomeBonus"]>;
type RRewards = NonNullable<BotSettings["referralRewards"]>;
type MStone = RRewards["milestones"][number];

const DEFAULT_WB: WBonus = {
  enabled: false, points: 0, topupCents: 0,
  prepaidPlanIds: [], message: "",
};
const DEFAULT_RR: RRewards = {
  enabled: true,
  perReferrer: { points: 0, topupCents: 0, planIds: [] },
  milestones: [],
};

function PlanMultiSelect({
  label, hint, plans, value, onChange,
}: {
  label: string; hint?: string;
  plans: Array<{ id: string; name: string }>;
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const toggle = (id: string) => {
    const set = new Set(value);
    if (set.has(id)) set.delete(id); else set.add(id);
    onChange(Array.from(set));
  };
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      <div className="max-h-40 overflow-auto rounded-md border border-input bg-background p-2 space-y-1">
        {plans.length === 0 ? (
          <div className="text-xs text-muted-foreground p-1">No plans available.</div>
        ) : plans.map((p) => (
          <label key={p.id} className="flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted/40 cursor-pointer">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-primary"
              checked={value.includes(p.id)}
              onChange={() => toggle(p.id)}
            />
            <span className="truncate">{p.name}</span>
          </label>
        ))}
      </div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

function BotRewardsEditor({ program }: { program: React.ReactNode }) {



  const qc = useQueryClient();
  const { data: bot } = useQuery({ queryKey: ["bot"], queryFn: () => api.bot.get() });
  const { data: plans = [] } = useQuery({ queryKey: ["plans"], queryFn: () => api.plans.list() });

  const [wb, setWb] = useState<WBonus>(DEFAULT_WB);
  const [rr, setRr] = useState<RRewards>(DEFAULT_RR);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!bot) return;
    const raw = bot.welcomeBonus ?? DEFAULT_WB;
    setWb({
      ...DEFAULT_WB,
      ...raw,
      prepaidPlanIds: raw.prepaidPlanIds ?? (raw.prepaidPlanId ? [raw.prepaidPlanId] : []),
    });
    const rrRaw = bot.referralRewards ?? DEFAULT_RR;
    setRr({
      ...DEFAULT_RR,
      ...rrRaw,
      milestones: (rrRaw.milestones ?? []).map((m) => ({
        ...m,
        planIds: m.planIds ?? (m.planId ? [m.planId] : []),
      })),
    });
    setDirty(false);
  }, [bot]);

  const patchWb = (v: Partial<WBonus>) => { setWb((w) => ({ ...w, ...v })); setDirty(true); };
  const patchRr = (v: Partial<RRewards>) => { setRr((r) => ({ ...r, ...v })); setDirty(true); };
  const patchMs = (i: number, v: Partial<MStone>) =>
    patchRr({ milestones: rr.milestones.map((m, idx) => idx === i ? { ...m, ...v } : m) });
  const addMilestone = () => patchRr({
    milestones: [...rr.milestones, {
      count: 10, points: 0, topupCents: 0, planIds: [],
      message: "Thanks for spreading the word!",
    }],
  });
  const rmMilestone = (i: number) =>
    patchRr({ milestones: rr.milestones.filter((_, idx) => idx !== i) });


  const save = useMutation({
    mutationFn: () => api.bot.save({ welcomeBonus: wb, referralRewards: rr }),
    onSuccess: () => {
      toast.success("Rewards saved", { important: true });
      setDirty(false);
      qc.invalidateQueries({ queryKey: ["bot"] });
    },
    onError: (e: unknown) => toast.error((e as Error).message || "Failed to save"),
  });

  const num = (fn: (v: number) => void) =>
    (e: React.ChangeEvent<HTMLInputElement>) => fn(Number(e.target.value) || 0);

  return (
    <Card className="border-border/60 bg-card/70 backdrop-blur">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Gift className="h-4 w-4 text-primary" /> Referral program and rewards
            </CardTitle>
            <CardDescription>
              Set the points value, invitation limits, welcome gifts and milestone rewards.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {dirty && <Badge variant="outline" className="text-warning border-warning/40">Unsaved</Badge>}
            <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
              {save.isPending ? "Saving…" : "Save rewards"}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {program}
        <div className="rounded-lg border border-border/60 bg-background/40 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-semibold flex items-center gap-2">
                <Sparkles className="h-3.5 w-3.5 text-primary" /> Welcome bonus (signup)
              </div>
              <div className="text-xs text-muted-foreground">
                Granted once when a new user runs /start for the first time — independent of referrals.
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Label className="text-xs text-muted-foreground">Enabled</Label>
              <Switch checked={!!wb.enabled} onCheckedChange={(v) => patchWb({ enabled: v })} />
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <NumField label="Points" value={wb.points || 0} onChange={(v) => patchWb({ points: Math.max(0, v) })} />
            <NumField label="Top-up (cents)" value={wb.topupCents || 0}
              onChange={(v) => patchWb({ topupCents: Math.max(0, v) })} />

            <div className="space-y-1.5 md:col-span-1">
              <Label className="text-xs">Welcome message</Label>
              <Textarea rows={2} placeholder="Welcome aboard! 🎉"
                value={wb.message} onChange={(e) => patchWb({ message: e.target.value })} />
            </div>
          </div>
          <PlanMultiSelect
            label="Gift plans on first /start"
            hint="Each selected plan is gifted once as a prepaid credit."
            plans={plans as any[]}
            value={wb.prepaidPlanIds ?? []}
            onChange={(ids) => patchWb({ prepaidPlanIds: ids })}
          />
        </div>


        {/* Referral rewards */}
        <div className="rounded-lg border border-border/60 bg-background/40 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-semibold flex items-center gap-2">
                <Trophy className="h-3.5 w-3.5 text-primary" /> Per-referral reward (referrer)
              </div>
              <div className="text-xs text-muted-foreground">
                Credited to the inviter as soon as the invited user starts the bot — no trial or purchase required.
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Label className="text-xs text-muted-foreground">Enabled</Label>
              <Switch checked={rr.enabled !== false}
                onCheckedChange={(v) => patchRr({ enabled: v })} />
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <NumField label="Points per referral"
              value={rr.perReferrer.points || 0}
              onChange={(v) => patchRr({ perReferrer: { ...rr.perReferrer, points: Math.max(0, v) } })} />
            <NumField label="Top-up per referral (cents)"
              value={rr.perReferrer.topupCents || 0}
              onChange={(v) => patchRr({ perReferrer: { ...rr.perReferrer, topupCents: Math.max(0, v) } })} />
          </div>

          <PlanMultiSelect
            label="Gift plans per referral"
            hint="Each selected plan is gifted once per confirmed referral."
            plans={plans as any[]}
            value={rr.perReferrer.planIds ?? []}
            onChange={(ids) => patchRr({ perReferrer: { ...rr.perReferrer, planIds: ids } })}
          />


          <div className="flex items-center justify-between pt-2">
            <div className="text-sm font-semibold flex items-center gap-2">
              <Gift className="h-3.5 w-3.5 text-primary" /> Milestone rewards
            </div>
            <Button variant="outline" size="sm" onClick={addMilestone}>
              <Plus className="mr-1 h-3.5 w-3.5" /> Add milestone
            </Button>
          </div>

          {rr.milestones.length === 0 ? (
            <div className="rounded-md border border-dashed border-border/60 p-4 text-sm text-muted-foreground">
              No milestones. Add one to gift a plan (or extra points/top-up) at e.g. 10 referrals.
            </div>
          ) : rr.milestones.map((m, i) => (
            <div key={i} className="rounded-md border border-border/60 p-3 space-y-3 bg-card/60">
              <div className="flex items-center justify-between">
                <div className="text-xs font-medium text-muted-foreground">Milestone #{i + 1}</div>
                <Button variant="ghost" size="sm" onClick={() => rmMilestone(i)}>
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="grid gap-3 md:grid-cols-3">
                <NumField label="At N referrals" value={m.count || 0}
                  onChange={(v) => patchMs(i, { count: Math.max(1, v || 1) })} />
                <NumField label="Points" value={m.points || 0}
                  onChange={(v) => patchMs(i, { points: Math.max(0, v) })} />
                <NumField label="Top-up (cents)" value={m.topupCents || 0}
                  onChange={(v) => patchMs(i, { topupCents: Math.max(0, v) })} />


              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <PlanMultiSelect
                  label="Gift plans"
                  hint="Select one or many — each gets gifted once."
                  plans={plans as any[]}
                  value={m.planIds ?? []}
                  onChange={(ids) => patchMs(i, { planIds: ids })}
                />
                <div className="space-y-1.5">
                  <Label className="text-xs">Message</Label>
                  <Input value={m.message}
                    onChange={(e) => patchMs(i, { message: e.target.value })} />
                </div>
              </div>

            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
