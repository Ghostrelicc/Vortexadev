import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Wallet, Coins, DollarSign, Package, Gift, Download, Send, CheckCircle2, XCircle,
  Hourglass, ArrowUpRight, ArrowDownRight, Sparkles, ArrowLeft, Mail,
} from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import { Clock, Receipt } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberField } from "@/components/ui/number-field";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, formatMoney, formatDateTime } from "@/lib/api";
import { toast } from "@/lib/toast";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { StatCard } from "@/components/patterns/stat-card";

export const Route = createFileRoute("/_authed/wallet-tracks")({
  head: () => ({
    meta: [
{ title: "Wallet ledger — ReignovaX VPN" },
{ name: "description", content: "Points, Top-up money and Prepaid subscriptions with approval workflows and monthly statements." },
{ property: "og:title", content: "Wallet ledger — ReignovaX VPN" },
{ property: "og:description", content: "Points, Top-up money and Prepaid subscriptions with approval workflows and monthly statements." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
],
  }),
  validateSearch: (search: Record<string, unknown>): { tab?: "approvals" } =>
    search.tab === "approvals" ? { tab: "approvals" } : {},
  component: WalletTracksPage,
});

type Track = "points" | "money" | "prepaid";
const TRACK_META: Record<Track, { label: string; icon: any; tone: string; unit: string }> = {
  points: { label: "Points", icon: Coins, tone: "text-warning", unit: "pts" },
  money: { label: "Top-up", icon: DollarSign, tone: "text-success", unit: "$" },
  prepaid: { label: "Prepaid", icon: Package, tone: "text-primary", unit: "×" },
};

/** Track → StatCard tone (colours the tile rail + icon to match the track). */
const TRACK_TONE = { points: "warning", money: "success", prepaid: "primary" } as const;

function fmtTrackAmount(track: Track, amount: number) {
  if (track === "money") return `$${(amount / 100).toFixed(2)}`;
  return amount.toLocaleString();
}

function WalletTracksPage() {
  const { tab } = Route.useSearch();
  const qc = useQueryClient();
  const { data: summary } = useQuery({ queryKey: ["wallet-summary"], queryFn: () => api.wallet.summary(), refetchInterval: 10000 });
  const { data: requests } = useQuery({ queryKey: ["wallet-requests"], queryFn: () => api.wallet.requests() });
  const { data: plans = [] } = useQuery({ queryKey: ["plans"], queryFn: () => api.plans.list() });

  const totals = useMemo(() => {
    let points = 0, money = 0, prepaid = 0;
    for (const u of summary?.users ?? []) { points += u.points; money += u.moneyCents; prepaid += u.prepaidCount; }
    return { points, money, prepaid };
  }, [summary]);

  const [giftOpen, setGiftOpen] = useState(false);
  const [gift, setGift] = useState({ telegramId: "", track: "money" as Track, amount: 500, planId: "", reason: "Admin gift" });
  const doGift = useMutation({
    mutationFn: () => api.wallet.gift(gift.telegramId.trim(), gift.track, Math.round(gift.amount),
      gift.reason || "Admin gift", gift.track === "prepaid" ? gift.planId : undefined),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["wallet-summary"] });
      qc.invalidateQueries({ queryKey: ["wallet-txns"] });
      toast.success("Gift delivered", { important: true }); setGiftOpen(false);
    },
    onError: (e: any) => toast.error(e?.message || "Failed"),
  });

  const monthly = useMutation({
    mutationFn: () => api.wallet.monthlyClose(),
    onSuccess: (r) => toast.success(`Statements: ${r.sent} sent, ${r.failed} failed (${r.users} users)`, { important: true }),
    onError: (e: any) => toast.error(e?.message || "Failed"),
  });

  return (
    <PageBody>
      <PageHeader
        icon={Wallet}
        title="Wallet ledger"
        description="Each purchase is tagged to its source track."
        actions={
          <>
            <Button asChild size="sm" variant="ghost"><Link to="/wallet"><ArrowLeft className="mr-1 h-3.5 w-3.5" /> Wallet overview</Link></Button>
            <a href={api.wallet.exportUrl()} target="_blank" rel="noreferrer">
              <Button size="sm" variant="outline"><Download className="mr-1 h-3.5 w-3.5" /> Export XLSX</Button>
            </a>
            <Button size="sm" variant="outline" onClick={() => monthly.mutate()} disabled={monthly.isPending}>
              <Mail className="mr-1 h-3.5 w-3.5" /> Send monthly
            </Button>
            <Button size="sm" onClick={() => setGiftOpen(true)}>
              <Gift className="mr-1 h-3.5 w-3.5" /> Gift wallet
            </Button>
          </>
        }
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <BalanceCard track="points" total={totals.points} pending={0} />
        <BalanceCard track="money" total={totals.money} pending={summary?.pending.topup ?? 0} />
        <BalanceCard track="prepaid" total={totals.prepaid} pending={summary?.pending.prepaid ?? 0} />
      </div>

      <Tabs key={tab ?? "overview"} defaultValue={tab ?? "overview"} className="w-full">
        <TabsList className="h-auto w-full flex-wrap sm:w-auto">
          <TabsTrigger value="overview"><Sparkles className="mr-1.5 h-3.5 w-3.5" />Overview</TabsTrigger>
          <TabsTrigger value="points"><Coins className="mr-1.5 h-3.5 w-3.5" />Points</TabsTrigger>
          <TabsTrigger value="money"><DollarSign className="mr-1.5 h-3.5 w-3.5" />Top-up</TabsTrigger>
          <TabsTrigger value="prepaid"><Package className="mr-1.5 h-3.5 w-3.5" />Prepaid</TabsTrigger>
          <TabsTrigger value="approvals">
            <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />Approvals
            {(summary?.pending.topup ?? 0) + (summary?.pending.prepaid ?? 0) > 0 && (
              <Badge className="ml-1.5 h-4 min-w-4 rounded-full px-1 text-xs" variant="destructive">
                {(summary?.pending.topup ?? 0) + (summary?.pending.prepaid ?? 0)}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4">
          <OverviewPane summary={summary} />
        </TabsContent>
        <TabsContent value="points" className="mt-4"><TrackPane track="points" /></TabsContent>
        <TabsContent value="money" className="mt-4"><TrackPane track="money" /></TabsContent>
        <TabsContent value="prepaid" className="mt-4"><TrackPane track="prepaid" /></TabsContent>
        <TabsContent value="approvals" className="mt-4">
          <ApprovalsPane requests={requests} plans={plans} />
        </TabsContent>
      </Tabs>

      {/* Gift dialog */}
      <Dialog open={giftOpen} onOpenChange={setGiftOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Adjust balance</DialogTitle>
            <DialogDescription>Credit or debit a user's wallet. Amounts are in cents for Top-up, count for Prepaid.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1"><Label>Telegram ID</Label>
              <Input value={gift.telegramId} onChange={(e) => setGift({ ...gift, telegramId: e.target.value })} placeholder="123456789" /></div>
            <div className="grid gap-1"><Label>Track</Label>
              <Select value={gift.track} onValueChange={(v) => setGift({ ...gift, track: v as Track })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="points">Points</SelectItem>
                  <SelectItem value="money">Top-up (money)</SelectItem>
                  <SelectItem value="prepaid">Prepaid subscription</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {gift.track === "prepaid" && (
              <div className="grid gap-1"><Label>Plan</Label>
                <Select value={gift.planId} onValueChange={(v) => setGift({ ...gift, planId: v })}>
                  <SelectTrigger><SelectValue placeholder="Choose plan" /></SelectTrigger>
                  <SelectContent>
                    {plans.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}{p.active === false ? " (not on sale)" : ""}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid gap-1">
              <Label>{gift.track === "money" ? "Amount (cents)" : gift.track === "prepaid" ? "Quantity" : "Points"}</Label>
              <NumberField value={gift.amount} onChange={(e) => setGift({ ...gift, amount: Number(e.target.value) || 0 })} />
            </div>
            <div className="grid gap-1"><Label>Reason</Label>
              <Input value={gift.reason} onChange={(e) => setGift({ ...gift, reason: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setGiftOpen(false)}>Cancel</Button>
            <Button onClick={() => doGift.mutate()} disabled={doGift.isPending || !gift.telegramId.trim()}>
              <Send className="mr-1.5 h-3.5 w-3.5" /> Send gift
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageBody>
  );
}

function BalanceCard({ track, total, pending }: { track: Track; total: number; pending: number }) {
  const meta = TRACK_META[track];
  return (
    <StatCard
      icon={meta.icon}
      label={meta.label}
      value={fmtTrackAmount(track, total)}
      tone={TRACK_TONE[track]}
      hint="Across all users"
      action={pending > 0 && (
        <Badge variant="outline" className="border-warning/40 text-warning">
          <Hourglass className="mr-1 h-3 w-3" /> {pending} pending
        </Badge>
      )}
    />
  );
}

function OverviewPane({ summary }: { summary: any }) {
  const recent = summary?.recent ?? [];
  const users = summary?.users ?? [];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="overflow-hidden p-0">
        <CardHeaderRow title="Top wallet holders" meta={<span className="text-caption text-muted-foreground">{users.length} users</span>} />
        <div className="overflow-hidden border-t-0 p-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Telegram</TableHead>
                <TableHead className="text-right">Points</TableHead>
                <TableHead className="text-right">Money</TableHead>
                <TableHead className="text-right">Prepaid</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...users].sort((a: any, b: any) => (b.moneyCents + b.points * 100 + b.prepaidCount * 1000) - (a.moneyCents + a.points * 100 + a.prepaidCount * 1000)).slice(0, 12).map((u: any) => (
                <TableRow key={u.telegramId}>
                  <TableCell className="font-mono text-xs">{u.telegramId}</TableCell>
                  <TableCell className="text-right tabular-nums">{u.points.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">${(u.moneyCents / 100).toFixed(2)}</TableCell>
                  <TableCell className="text-right tabular-nums">{u.prepaidCount}</TableCell>
                </TableRow>
              ))}
              {users.length === 0 && (
                <TableRow><TableCell colSpan={4} className="py-6"><EmptyState inset icon={Wallet} title="No wallet activity" description="Balances appear here after the first credit or debit." className="border-0 bg-transparent" /></TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
      <Card className="overflow-hidden p-0">
        <CardHeaderRow title="Recent activity" />
        <div className="max-h-96 space-y-1 overflow-y-auto p-4">
          {recent.slice(0, 40).map((t: any) => {
            const meta = TRACK_META[t.track as Track];
            const Icon = meta.icon;
            const positive = t.delta >= 0;
            return (
              <div key={t.id} className="flex items-center gap-3 rounded-md border border-border/30 bg-card/30 p-2 text-xs">
                <Icon className={`h-4 w-4 ${meta.tone}`} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{t.note || t.kind}</div>
                  <div className="text-xs text-muted-foreground">{formatDateTime(t.ts)} · <span className="font-mono">{t.telegram_id}</span></div>
                </div>
                <div className={`text-right tabular-nums ${positive ? "text-success" : "text-destructive"}`}>
                  {positive ? <ArrowUpRight className="inline h-3 w-3" /> : <ArrowDownRight className="inline h-3 w-3" />}
                  {" "}{fmtTrackAmount(t.track, Math.abs(t.delta))}
                </div>
              </div>
            );
          })}
          {recent.length === 0 && <EmptyState inset icon={Receipt} title="No transactions yet" description="Recent wallet movements will be listed here." />}
        </div>
      </Card>
    </div>
  );
}

function TrackPane({ track }: { track: Track }) {
  const { data: txs = [] } = useQuery({
    queryKey: ["wallet-txns", track],
    queryFn: () => api.wallet.txns(track),
    refetchInterval: 15000,
  });
  const totals = useMemo(() => {
    let credited = 0, spent = 0;
    for (const t of txs) { if (t.delta >= 0) credited += t.delta; else spent += -t.delta; }
    return { credited, spent, net: credited - spent };
  }, [txs]);
  const meta = TRACK_META[track];

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Credited" value={fmtTrackAmount(track, totals.credited)} trend="up" tone="success" />
        <StatCard label="Spent" value={fmtTrackAmount(track, totals.spent)} trend="down" tone="destructive" />
        <StatCard label="Net position" value={fmtTrackAmount(track, totals.net)} tone="primary" />
      </div>
      <Card className="overflow-hidden p-0">
        <CardHeaderRow
          title={`${meta.label} ledger`}
          meta={<a href={api.wallet.exportUrl()} target="_blank" rel="noreferrer">
            <Button size="sm" variant="outline"><Download className="mr-1 h-3.5 w-3.5" /> XLSX</Button>
          </a>}
        />
        <div className="overflow-hidden p-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>User</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Note</TableHead>
                <TableHead className="text-right">Delta</TableHead>
                <TableHead className="text-right">Balance</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {txs.slice(0, 300).map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="text-xs whitespace-nowrap">{formatDateTime(t.ts)}</TableCell>
                  <TableCell className="font-mono text-xs">{t.telegram_id}</TableCell>
                  <TableCell><Badge variant="outline" className="text-xs">{t.kind}</Badge></TableCell>
                  <TableCell className="max-w-[280px] truncate text-xs">{t.note || t.ref}</TableCell>
                  <TableCell className={`text-right tabular-nums ${t.delta >= 0 ? "text-success" : "text-destructive"}`}>
                    {t.delta >= 0 ? "+" : "−"}{fmtTrackAmount(track, Math.abs(t.delta))}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{fmtTrackAmount(track, t.balance_after)}</TableCell>
                </TableRow>
              ))}
              {txs.length === 0 && (
                <TableRow><TableCell colSpan={6} className="py-6"><EmptyState inset icon={Receipt} title={`No ${meta.label.toLowerCase()} transactions`} description="Nothing has been recorded on this track yet." className="border-0 bg-transparent" /></TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
    </div>
  );
}

function ApprovalsPane({ requests, plans }: { requests: any; plans: any[] }) {
  const qc = useQueryClient();
  const [note, setNote] = useState<Record<string, string>>({});
  const planName = (id: string) => plans.find((p) => p.id === id)?.name || id;

  const decideTopup = useMutation({
    mutationFn: async ({ id, approve }: { id: number; approve: boolean }) =>
      api.wallet.decideTopup(id, approve, note[`t${id}`] || ""),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["wallet-requests"] });
      qc.invalidateQueries({ queryKey: ["wallet-summary"] });
      toast.success("Decision recorded", { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Failed"),
  });
  const decidePrepaid = useMutation({
    mutationFn: async ({ id, approve }: { id: number; approve: boolean }) =>
      api.wallet.decidePrepaid(id, approve, note[`p${id}`] || ""),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["wallet-requests"] });
      qc.invalidateQueries({ queryKey: ["wallet-summary"] });
      toast.success("Decision recorded", { important: true });
    },
    onError: (e: any) => toast.error(e?.message || "Failed"),
  });

  const topups = requests?.topup ?? [];
  const prepaids = requests?.prepaid ?? [];
  const pendingT = topups.filter((r: any) => r.status === "pending");
  const pendingP = prepaids.filter((r: any) => r.status === "pending");

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden p-0">
        <CardHeaderRow title={<>Pending top-up requests <Badge className="ml-2">{pendingT.length}</Badge></>} />
        <div className="space-y-2 p-4">
          {pendingT.map((r: any) => (
            <div key={r.id} className="rounded-md border border-border/40 bg-card/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-medium">#{r.id} · <span className="font-mono text-xs">{r.telegram_id}</span></div>
                  <div className="text-xs text-muted-foreground">
                    ${(r.amount_cents / 100).toFixed(2)} via {r.method} · {formatDateTime(r.ts)}
                  </div>
                  {r.has_proof ? <Badge variant="outline" className="mt-1">Screenshot sent in Telegram</Badge> : null}
                  {r.ref_note && <div className="mt-1 text-xs italic">"{r.ref_note}"</div>}
                </div>
                <div className="flex items-center gap-2">
                  <Input className="h-8 w-40 text-xs" placeholder="Admin note (optional)" value={note[`t${r.id}`] || ""} onChange={(e) => setNote({ ...note, [`t${r.id}`]: e.target.value })} />
                  <Button size="sm" variant="outline" onClick={() => decideTopup.mutate({ id: r.id, approve: false })}>
                    <XCircle className="mr-1 h-3.5 w-3.5" /> Reject
                  </Button>
                  <Button size="sm" onClick={() => decideTopup.mutate({ id: r.id, approve: true })}>
                    <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve
                  </Button>
                </div>
              </div>
            </div>
          ))}
          {pendingT.length === 0 && <EmptyState inset icon={Clock} title="No pending top-ups" description="Top-up requests awaiting a decision show up here." />}
        </div>
      </Card>

      <Card className="overflow-hidden p-0">
        <CardHeaderRow title={<>Pending prepaid requests <Badge className="ml-2">{pendingP.length}</Badge></>} />
        <div className="space-y-2 p-4">
          {pendingP.map((r: any) => (
            <div key={r.id} className="rounded-md border border-border/40 bg-card/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-medium">#{r.id} · <span className="font-mono text-xs">{r.telegram_id}</span></div>
                  <div className="text-xs text-muted-foreground">
                    {r.qty} × <b>{planName(r.plan_id)}</b> · {formatDateTime(r.ts)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Input className="h-8 w-40 text-xs" placeholder="Admin note (optional)" value={note[`p${r.id}`] || ""} onChange={(e) => setNote({ ...note, [`p${r.id}`]: e.target.value })} />
                  <Button size="sm" variant="outline" onClick={() => decidePrepaid.mutate({ id: r.id, approve: false })}>
                    <XCircle className="mr-1 h-3.5 w-3.5" /> Reject
                  </Button>
                  <Button size="sm" onClick={() => decidePrepaid.mutate({ id: r.id, approve: true })}>
                    <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve
                  </Button>
                </div>
              </div>
            </div>
          ))}
          {pendingP.length === 0 && <EmptyState inset icon={Clock} title="No pending prepaid requests" description="Prepaid requests awaiting a decision show up here." />}
        </div>
      </Card>

      <Card className="overflow-hidden p-0">
        <CardHeaderRow title="Recent decisions" />
        <div className="grid gap-4 p-4 lg:grid-cols-2">
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">Top-up history</div>
            <div className="max-h-72 space-y-1 overflow-y-auto text-xs">
              {topups.filter((r: any) => r.status !== "pending").slice(0, 30).map((r: any) => (
                <div key={r.id} className="flex items-center justify-between rounded border border-border/30 bg-card/30 p-2">
                  <div><span className="font-mono">{r.telegram_id}</span> · ${(r.amount_cents / 100).toFixed(2)}</div>
                  <StatusBadge status={r.status} />
                </div>
              ))}
              {topups.filter((r: any) => r.status !== "pending").length === 0 && (
                <div className="py-3 text-center text-muted-foreground">No history</div>)}
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">Prepaid history</div>
            <div className="max-h-72 space-y-1 overflow-y-auto text-xs">
              {prepaids.filter((r: any) => r.status !== "pending").slice(0, 30).map((r: any) => (
                <div key={r.id} className="flex items-center justify-between rounded border border-border/30 bg-card/30 p-2">
                  <div><span className="font-mono">{r.telegram_id}</span> · {r.qty}× {planName(r.plan_id)}</div>
                  <StatusBadge status={r.status} />
                </div>
              ))}
              {prepaids.filter((r: any) => r.status !== "pending").length === 0 && (
                <div className="py-3 text-center text-muted-foreground">No history</div>)}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  if (status === "approved") return <Badge className="bg-success/15 text-success border-success/30" variant="outline">Approved</Badge>;
  if (status === "rejected") return <Badge className="bg-destructive/15 text-destructive border-destructive/30" variant="outline">Rejected</Badge>;
  return <Badge variant="outline">{status}</Badge>;
}