import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  Check, X, PauseCircle, MessageSquare, Send, Undo2, ShoppingBag,
  CreditCard, Search, Rows3, Rows4, FileText,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusLabel } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CardHeaderHint, CardHeaderRow } from "@/components/patterns/card-header";
import { SavedViewsMenu } from "@/components/saved-views";
import { setDensity, useUiPrefs } from "@/lib/ui-prefs";
import { api, formatDateTime, formatMoney, type Payment } from "@/lib/api";
import { toast } from "@/lib/toast";
import { PageBody, PageHeader, GRID_3 } from "@/components/patterns/page";
import { StatCard } from "@/components/patterns/stat-card";
import { EmptyState } from "@/components/patterns/empty-state";

export const Route = createFileRoute("/_authed/payments")({
  head: () => ({ meta: [
{ title: "Payments — ReignovaX VPN" },
{ name: "description", content: "Manage customer payments in ReignovaX VPN." },
{ property: "og:title", content: "Payments — ReignovaX VPN" },
{ property: "og:description", content: "Manage customer payments in ReignovaX VPN." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  validateSearch: (s: Record<string, unknown>): { status?: PaymentStatusFilter } => {
    if (typeof s.status === "string" && ["pending", "approved", "rejected", "revoked", "on_hold", "all"].includes(s.status)) {
      return { status: s.status as PaymentStatusFilter };
    }
    return {};
  },
  component: PaymentsPage,
});

type ActionMode = "reject" | "hold" | "message";
type PaymentStatusFilter = Payment["status"] | "all";

const REJECT_PRESETS = [
  "Screenshot is unclear — please re-upload a clearer image.",
  "Payment amount doesn't match the plan price.",
  "We couldn't find your transaction in our records.",
  "Duplicate payment — please contact support.",
];

const HOLD_PRESETS = [
  "We're verifying your payment with the bank. This usually takes a few hours.",
  "Please send the transaction ID / reference number in a reply.",
  "Awaiting network confirmations for your crypto payment.",
];

const STATUS_LABEL: Record<Payment["status"], string> = {
  pending: "Pending",
  on_hold: "On hold",
  approved: "Received",
  rejected: "Rejected",
  revoked: "Revoked",
};

function PaymentsPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const [status, setStatus] = useState<PaymentStatusFilter>(search.status ?? "pending");
  useEffect(() => { setStatus(search.status ?? "pending"); }, [search.status]);
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [proof, setProof] = useState<Payment | null>(null);
  const [active, setActive] = useState<Payment | null>(null);
  const [mode, setMode] = useState<ActionMode>("reject");
  const [reason, setReason] = useState("");
  const prefs = useUiPrefs();

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["payments", status],
    queryFn: () => api.payments.list(status === "all" ? undefined : status),
  });
  const wallet = useQuery({ queryKey: ["wallet-summary"], queryFn: () => api.wallet.summary() });
  const received = useQuery({ queryKey: ["payments", "approved"], queryFn: () => api.payments.list("approved") });
  const direct = received.data?.reduce((total, row) => total + (row.funding?.cashCents ?? 0), 0);
  const deposits = wallet.data?.funding?.filter((source) => source.paidCents > 0).map((source) =>
    new Intl.NumberFormat(undefined, { style: "currency", currency: source.currency === "PKR" ? "PKR" : "USD" }).format(source.paidCents / 100)
  ).join(" · ");
  const qc = useQueryClient();
  function invalidatePayments() {
    for (const key of ["payments", "payments-approved", "invoices", "wallet-summary"]) {
      void qc.invalidateQueries({ queryKey: [key] });
    }
  }
  const approve = useMutation({
    mutationFn: (id: string) => api.payments.decide(id, "approved"),
    onError: (e: Error) => toast.error(e?.message || "Approve failed — the account was NOT provisioned"),
    onSuccess: () => { invalidatePayments(); toast.success("Approved — account provisioned", { important: true }); },
  });
  const bulkApprove = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) await api.payments.decide(id, "approved");
      return ids.length;
    },
    onSuccess: (count) => {
      invalidatePayments();
      setSelected({});
      toast.success(`Approved ${count} payment${count === 1 ? "" : "s"}`, { important: true });
    },
    onError: (e: Error) => {
      invalidatePayments();
      toast.error(e?.message || "Bulk approval stopped early");
    },
  });
  const revoke = useMutation({
    mutationFn: (p: Payment) => {
      const reason = window.prompt(
        `Revoke approval on order ${p.id}?\n\nThis moves the order back to Pending and deletes the account that was created. Optional reason (shown to the user):`,
        "",
      );
      if (reason === null) throw new Error("__cancelled__");
      return api.payments.revoke(p.id, reason.trim() || undefined, true);
    },
    onSuccess: (r) => {
      invalidatePayments();
      toast.success(`Approval revoked${r?.removed?.length ? ` — removed ${r.removed.length} account(s)` : ""}`, { important: true });
    },
    onError: (e: Error) => { if (e.message !== "__cancelled__") toast.error(e.message || "Could not revoke"); },
  });
  const submit = useMutation({
    mutationFn: async () => {
      if (!active) return;
      const text = reason.trim();
      if (mode === "message") {
        if (!text) throw new Error("Type a message first");
        return api.payments.message(active.id, text);
      }
      return api.payments.decide(active.id, mode === "reject" ? "rejected" : "on_hold", text || undefined);
    },
    onSuccess: () => {
      invalidatePayments();
      toast.success(
        mode === "reject" ? "Rejected — user notified via bot"
        : mode === "hold" ? "On hold — user notified via bot"
        : "Message sent to user"
      , { important: true });
      setActive(null); setReason("");
    },
    onError: (e: Error) => toast.error(e.message || "Failed"),
  });

  const open = (p: Payment, m: ActionMode) => { setActive(p); setMode(m); setReason(""); };

  const presets = mode === "reject" ? REJECT_PRESETS : mode === "hold" ? HOLD_PRESETS : [];

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = data ?? [];
    if (!needle) return list;
    return list.filter((p) =>
      `${p.telegramName ?? ""} ${p.telegramId ?? ""} ${p.planName ?? ""}`.toLowerCase().includes(needle),
    );
  }, [data, q]);

  const eligibleRows = rows.filter((p) => p.status === "pending" || p.status === "on_hold");
  const selectedEligible = eligibleRows.filter((p) => selected[p.id]);
  const selectedCount = selectedEligible.length;
  const allEligibleSelected = eligibleRows.length > 0 && selectedCount === eligibleRows.length;

  const changeStatus = (next: PaymentStatusFilter) => {
    setStatus(next);
    setSelected({});
    void navigate({
      search: (prev) => ({ ...prev, status: next === "pending" ? undefined : next }),
      replace: true,
    });
  };

  return (
    <PageBody>
      <PageHeader
        icon={CreditCard}
        title="Payments"
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to="/purchased-accounts"><ShoppingBag className="mr-1.5 h-3.5 w-3.5" /> Purchased accounts</Link>
          </Button>
        }
      />
      <div className={GRID_3}>
        <StatCard icon={Check} label="Direct payments received" value={direct === undefined ? "—" : formatMoney(direct)} tone="success" />
        <StatCard icon={CreditCard} label="Paid wallet deposits" value={wallet.data ? deposits || "None" : "—"} tone="primary" />
        <StatCard icon={PauseCircle} label="Wallet requests" value={wallet.data ? (wallet.data.pending.topup + wallet.data.pending.prepaid) : "—"} tone="warning"
          hint={<Link to="/wallet-tracks" search={{ tab: "approvals" }} className="underline underline-offset-2">Review top-ups and prepaid requests</Link>} />
      </div>
      <Tabs value={status} onValueChange={(v) => changeStatus(v as PaymentStatusFilter)}>
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="pending">Pending</TabsTrigger>
          <TabsTrigger value="on_hold">On hold</TabsTrigger>
          <TabsTrigger value="approved">Received</TabsTrigger>
          <TabsTrigger value="rejected">Rejected</TabsTrigger>
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>

      <Card className="overflow-hidden">
        <CardHeaderRow
          icon={CreditCard}
          title="Payment queue"
          subtitle={
            <CardHeaderHint>
              {rows.length} of {data?.length ?? 0} orders · {status === "all" ? "all statuses" : STATUS_LABEL[status]}
            </CardHeaderHint>
          }
          meta={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-56">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search buyer, ID or plan…"
                  className="h-8 w-full pl-8 text-xs"
                  aria-label="Search payments"
                />
              </div>
              <SavedViewsMenu
                scope="payments"
                current={{ status, q }}
                onApply={(v) => {
                  setStatus(v.status);
                  setQ(v.q);
                  setSelected({});
                }}
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5"
                aria-pressed={prefs.density === "compact"}
                title={prefs.density === "compact" ? "Comfortable density" : "Compact density"}
                onClick={() => setDensity(prefs.density === "compact" ? "comfortable" : "compact")}
              >
                {prefs.density === "compact" ? <Rows4 className="h-3.5 w-3.5" /> : <Rows3 className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{prefs.density === "compact" ? "Comfortable" : "Compact"}</span>
              </Button>
            </div>
          }
        />

        {selectedCount > 0 && (
          <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/30 px-4 py-2">
            <span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
              <Check className="h-3.5 w-3.5 text-primary" />
              {selectedCount} selected
            </span>
            <Button
              size="sm"
              className="ml-auto h-7"
              disabled={bulkApprove.isPending}
              onClick={() => bulkApprove.mutate(selectedEligible.map((p) => p.id))}
            >
              <Check className="mr-1 h-3.5 w-3.5" /> Approve {selectedCount}
            </Button>
            <Button size="sm" variant="ghost" className="h-7" onClick={() => setSelected({})}>
              Clear
            </Button>
          </div>
        )}

        {isPending ? (
          <div className="space-y-2 p-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-11 animate-pulse rounded-md bg-muted/50" />
            ))}
          </div>
        ) : isError ? (
          <div className="flex items-center justify-between gap-3 p-4">
            <p className="text-sm text-muted-foreground">Payments could not be loaded.</p>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>Retry</Button>
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={CreditCard}
            title={status === "approved" ? "No payments received yet" : "No payments here"}
            description={
              q
                ? "No orders match this search."
                : status === "pending"
                  ? "Orders appear after a customer submits payment proof in Telegram."
                  : undefined
            }
            inset
          />
        ) : (
          <div>
            <Table containerClassName="operator-table-scroll" className="operator-table min-w-[940px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-[44px] pl-4">
                    <Checkbox
                      aria-label="Select all approvable payments"
                      disabled={eligibleRows.length === 0}
                      checked={allEligibleSelected ? true : selectedCount > 0 ? "indeterminate" : false}
                      onCheckedChange={(value) =>
                        setSelected(
                          value
                            ? Object.fromEntries(eligibleRows.map((p) => [p.id, true]))
                            : {},
                        )
                      }
                    />
                  </TableHead>
                  <TableHead className="text-left">Buyer</TableHead>
                  <TableHead className="w-[150px] text-left">Plan</TableHead>
                  <TableHead className="w-[110px] text-right">Amount</TableHead>
                  <TableHead className="w-[170px] text-left">Submitted</TableHead>
                  <TableHead className="w-[120px] text-left">Status</TableHead>
                  <TableHead className="w-[92px] text-left">Proof</TableHead>
                  <TableHead className="w-[190px] pr-4 text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((p) => {
                  const selectable = p.status === "pending" || p.status === "on_hold";
                  return (
                    <TableRow key={p.id} className="group">
                      <TableCell className="pl-4">
                        {selectable ? (
                          <Checkbox
                            aria-label={`Select payment from ${p.telegramName}`}
                            checked={!!selected[p.id]}
                            onCheckedChange={(value) =>
                              setSelected((current) => ({ ...current, [p.id]: !!value }))
                            }
                          />
                        ) : (
                          <span className="text-muted-foreground/40">—</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="min-w-0">
                          <div className="truncate text-body-sm font-medium text-foreground">{p.telegramName}</div>
                          <div className="mt-0.5 font-mono text-caption text-muted-foreground">{p.telegramId}</div>
                          {p.note && (
                            <div className="mt-1 line-clamp-1 max-w-[280px] text-caption text-muted-foreground" title={p.note}>
                              {p.note}
                            </div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        <span className="line-clamp-2">{p.planName}</span>
                      </TableCell>
                      <TableCell className="text-right font-mono text-body-sm font-semibold tabular-nums text-foreground">
                        {formatMoney(p.amountCents)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatDateTime(p.createdAt)}
                      </TableCell>
                      <TableCell>
                        <StatusLabel
                          status={
                            p.status === "approved"
                              ? "approved"
                              : p.status === "rejected" || p.status === "revoked"
                                ? "rejected"
                                : p.status === "pending"
                                  ? "pending"
                                  : "warning"
                          }
                          label={STATUS_LABEL[p.status]}
                        />
                      </TableCell>
                      <TableCell>
                        {p.proofUrl ? (
                          <button
                            type="button"
                            onClick={() => setProof(p)}
                            className="block h-9 w-12 overflow-hidden rounded border border-border bg-muted/30 transition-colors hover:border-muted-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label={`View payment proof from ${p.telegramName}`}
                            title="View payment proof"
                          >
                            <img src={p.proofUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
                          </button>
                        ) : (
                          <span className="text-caption text-muted-foreground/60">None</span>
                        )}
                      </TableCell>
                      <TableCell className="pr-4">
                        <div className="row-actions flex items-center justify-end gap-0.5">
                          {(p.status === "pending" || p.status === "on_hold") && (
                            <>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                className="h-7 w-7 text-success hover:bg-success/10 hover:text-success"
                                title="Approve"
                                aria-label={`Approve payment from ${p.telegramName}`}
                                disabled={approve.isPending}
                                onClick={() => approve.mutate(p.id)}
                              >
                                <Check className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                                title="Reject"
                                aria-label={`Reject payment from ${p.telegramName}`}
                                onClick={() => open(p, "reject")}
                              >
                                <X className="h-3.5 w-3.5" />
                              </Button>
                              {p.status !== "on_hold" && (
                                <Button
                                  size="icon-sm"
                                  variant="ghost"
                                  className="h-7 w-7 text-muted-foreground hover:text-foreground"
                                  title="Put on hold"
                                  aria-label={`Put payment from ${p.telegramName} on hold`}
                                  onClick={() => open(p, "hold")}
                                >
                                  <PauseCircle className="h-3.5 w-3.5" />
                                </Button>
                              )}
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                                title="Message buyer"
                                aria-label={`Message ${p.telegramName}`}
                                onClick={() => open(p, "message")}
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          )}
                          {p.status === "approved" && (
                            <>
                              <Button asChild size="icon-sm" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-foreground" title="Open invoice" aria-label={`Open invoice for ${p.telegramName}`}>
                                <a href={api.invoices.pdfUrl(p.id)} target="_blank" rel="noreferrer">
                                  <FileText className="h-3.5 w-3.5" />
                                </a>
                              </Button>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                className="h-7 w-7 text-muted-foreground hover:text-foreground"
                                title="Message buyer"
                                aria-label={`Message ${p.telegramName}`}
                                onClick={() => open(p, "message")}
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                className="h-7 w-7 text-muted-foreground hover:text-destructive"
                                title="Revoke approval"
                                aria-label={`Revoke approval for ${p.telegramName}`}
                                disabled={revoke.isPending}
                                onClick={() => revoke.mutate(p)}
                              >
                                <Undo2 className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          )}
                          {(p.status === "rejected" || p.status === "revoked") && (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              className="h-7 w-7 text-muted-foreground hover:text-foreground"
                              title="Message buyer"
                              aria-label={`Message ${p.telegramName}`}
                              onClick={() => open(p, "message")}
                            >
                              <MessageSquare className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      {/* Proof lightbox */}
      <Dialog open={!!proof} onOpenChange={(o) => { if (!o) setProof(null); }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Payment proof</DialogTitle>
            <DialogDescription>
              {proof && (
                <span className="font-mono text-xs">
                  {proof.telegramName} · {formatMoney(proof.amountCents)} · {proof.planName}
                </span>
              )}
            </DialogDescription>
          </DialogHeader>
          {proof && (
            <div className="overflow-hidden rounded-lg border border-border bg-background">
              <img
                src={proof.proofUrl}
                alt={`Payment proof from ${proof.telegramName}`}
                className="max-h-[65vh] w-full object-contain"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!active} onOpenChange={(o) => { if (!o) { setActive(null); setReason(""); } }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {mode === "reject" ? "Reject payment" : mode === "hold" ? "Put payment on hold" : "Message buyer"}
            </DialogTitle>
            <DialogDescription>
              {active && (
                <span className="font-mono text-xs">
                  {active.telegramName} · {active.telegramId} · {formatMoney(active.amountCents)}
                </span>
              )}
              <br />
              {mode === "message"
                ? "This message is delivered directly in the Telegram bot chat."
                : "The buyer will be notified in Telegram with the reason below."}
            </DialogDescription>
          </DialogHeader>

          {presets.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {presets.map((t) => (
                <Button
                  key={t}
                  type="button"
                  variant="outline"
                  size="sm"
                  title={t}
                  onClick={() => setReason(t)}
                  className="rounded-full border border-border/60 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
                >
                  {t.length > 42 ? t.slice(0, 40) + "…" : t}
                </Button>
              ))}
            </div>
          )}

          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={
              mode === "reject" ? "Reason for rejection (shown to the user)…"
              : mode === "hold" ? "Why is this on hold? What do you need from the buyer?"
              : "Type your message to the buyer…"
            }
            rows={5}
            autoFocus
          />

          <DialogFooter>
            <Button variant="ghost" onClick={() => setActive(null)}>Cancel</Button>
            <Button
              onClick={() => submit.mutate()}
              disabled={submit.isPending || (mode === "message" && !reason.trim())}
              variant={mode === "reject" ? "destructive" : "default"}
            >
              {mode === "message" ? <><Send className="mr-1 h-4 w-4" /> Send</>
                : mode === "reject" ? <><X className="mr-1 h-4 w-4" /> Reject & notify</>
                : <><PauseCircle className="mr-1 h-4 w-4" /> Hold & notify</>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageBody>
  );
}
