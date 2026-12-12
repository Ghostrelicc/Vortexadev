import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Check, X, PauseCircle, MessageSquare, Send, Undo2, ImageOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { api, formatDateTime, formatMoney, type Payment } from "@/lib/api";
import { toast } from "sonner";
import { PageBody, PageHeader, GRID_3 } from "@/components/patterns/page";
import { StatCard } from "@/components/patterns/stat-card";
import { EmptyState } from "@/components/patterns/empty-state";
import { CreditCard } from "lucide-react";

export const Route = createFileRoute("/_authed/payments")({
  head: () => ({ meta: [
{ title: "Payments — ReignovaX VPN" },
{ name: "description", content: "Manage customer payments in ReignovaX VPN." },
{ property: "og:title", content: "Payments — ReignovaX VPN" },
{ property: "og:description", content: "Manage customer payments in ReignovaX VPN." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: PaymentsPage,
});

type ActionMode = "reject" | "hold" | "message";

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

/** Payment screenshot with a real empty state.
 *
 *  The old handler mutated the DOM from `onError`, so React could re-render
 *  the broken <img> straight back on the next poll and leave a black 4:3 box
 *  with a torn-image icon. State keeps the fallback stable. */
function ProofImage({ src, alt }: { src?: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className="relative flex aspect-[4/3] w-full flex-col items-center justify-center gap-2 overflow-hidden border-b border-border bg-muted/20 text-xs text-muted-foreground">
        <span className="grid h-10 w-10 place-items-center rounded-xl border border-border/70 bg-card/60">
          <ImageOff className="h-4 w-4 opacity-60" />
        </span>
        No proof attached
      </div>
    );
  }
  return (
    <div className="relative aspect-[4/3] w-full overflow-hidden border-b border-border bg-background">
      <img
        src={src}
        alt={alt}
        loading="lazy"
        className="h-full w-full object-contain"
        onError={() => setFailed(true)}
      />
    </div>
  );
}

function PaymentsPage() {
  const [status, setStatus] = useState<Payment["status"] | "all">("pending");
  const [active, setActive] = useState<Payment | null>(null);
  const [mode, setMode] = useState<ActionMode>("reject");
  const [reason, setReason] = useState("");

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
    onSuccess: () => { invalidatePayments(); toast.success("Approved — account provisioned"); },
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
      toast.success(`Approval revoked${r?.removed?.length ? ` — removed ${r.removed.length} account(s)` : ""}`);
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
      );
      setActive(null); setReason("");
    },
    onError: (e: Error) => toast.error(e.message || "Failed"),
  });

  const open = (p: Payment, m: ActionMode) => { setActive(p); setMode(m); setReason(""); };

  const presets = mode === "reject" ? REJECT_PRESETS : mode === "hold" ? HOLD_PRESETS : [];

  return (
    <PageBody>
      <PageHeader
        icon={CreditCard}
        title="Payments"
        description="Approve, hold, reject with a reason, or message the buyer directly on Telegram."
      />
      <div className="flex justify-end">
        <Button asChild variant="outline"><Link to="/purchased-accounts">Purchased accounts</Link></Button>
      </div>
      <div className={GRID_3}>
        <StatCard icon={Check} label="Direct payments received" value={direct === undefined ? "—" : formatMoney(direct)} tone="success" />
        <StatCard icon={CreditCard} label="Paid wallet deposits" value={wallet.data ? deposits || "None" : "—"} tone="primary" />
        <StatCard icon={PauseCircle} label="Wallet requests" value={wallet.data ? (wallet.data.pending.topup + wallet.data.pending.prepaid) : "—"} tone="warning"
          hint={<Link to="/wallet-tracks" search={{ tab: "approvals" }} className="underline underline-offset-2">Review top-ups and prepaid requests</Link>} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
          <Tabs value={status} onValueChange={(v) => setStatus(v as any)}>
            <TabsList className="h-auto flex-wrap">
              <TabsTrigger value="pending">Pending</TabsTrigger>
              <TabsTrigger value="on_hold">On hold</TabsTrigger>
              <TabsTrigger value="approved">Received</TabsTrigger>
              <TabsTrigger value="rejected">Rejected</TabsTrigger>
              <TabsTrigger value="all">All</TabsTrigger>
            </TabsList>
          </Tabs>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {isPending && <div className="col-span-full p-8 text-center text-sm text-muted-foreground">Loading payments…</div>}
        {isError && <div className="col-span-full flex items-center justify-between gap-3 rounded-lg border p-4">
          <p className="text-sm">Payments could not be loaded.</p><Button variant="outline" onClick={() => void refetch()}>Retry</Button>
        </div>}
        {(data ?? []).map((p, idx) => {
          const badgeVariant =
            p.status === "pending" ? "warning"
            : p.status === "approved" ? "success"
            : p.status === "on_hold" ? "info"
            : "destructive";
          return (
            <Card key={p.id} className="group relative overflow-hidden border-border/60 transition-colors hover:border-primary/40">
              <div className="absolute left-2 top-2 z-10 flex h-7 min-w-7 items-center justify-center rounded-full bg-background/80 px-2 font-mono text-xs font-semibold tabular-nums ring-1 ring-border/60 backdrop-blur">
                #{idx + 1}
              </div>
              {(p.proofUrl || p.status !== "approved") && <ProofImage key={p.proofUrl} src={p.proofUrl} alt="Payment proof" />}
              <div className="space-y-2 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 truncate font-medium">{p.telegramName}</div>
                  <Badge variant={badgeVariant as any} className="shrink-0 capitalize">
                    {p.status === "on_hold" ? "On hold" : p.status === "approved" ? "Received" : p.status}
                  </Badge>
                </div>
                <div className="mono text-xs text-muted-foreground">{p.telegramId}</div>
                <div className="flex items-center justify-between text-sm">
                  <span className="truncate text-muted-foreground">{p.planName}</span>
                  <span className="font-display text-lg font-semibold tabular-nums">{formatMoney(p.amountCents)}</span>
                </div>
                <div className="text-xs text-muted-foreground">{formatDateTime(p.createdAt)}</div>
                {p.note && (
                  <div className="rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">
                    {p.note}
                  </div>
                )}
                {(p.status === "pending" || p.status === "on_hold") && (
                  <div className="space-y-2 pt-2">
                    <div className="flex gap-2">
                      <Button size="sm" className="flex-1" onClick={() => approve.mutate(p.id)} disabled={approve.isPending}>
                        <Check className="mr-1 h-4 w-4" /> Approve
                      </Button>
                      <Button size="sm" variant="outline" className="flex-1" onClick={() => open(p, "reject")}>
                        <X className="mr-1 h-4 w-4" /> Reject
                      </Button>
                    </div>
                    <div className="flex gap-2">
                      {p.status !== "on_hold" && (
                        <Button size="sm" variant="outline" className="flex-1" onClick={() => open(p, "hold")}>
                          <PauseCircle className="mr-1 h-4 w-4" /> Hold
                        </Button>
                      )}
                      <Button size="sm" variant="outline" className="flex-1" onClick={() => open(p, "message")}>
                        <MessageSquare className="mr-1 h-4 w-4" /> Contact
                      </Button>
                    </div>
                  </div>
                )}
                {(p.status === "approved" || p.status === "rejected") && (
                  <div className="flex gap-2 pt-2">
                    <Button size="sm" variant="outline" className="flex-1" onClick={() => open(p, "message")}>
                      <MessageSquare className="mr-1 h-4 w-4" /> Message user
                    </Button>
                    {p.status === "approved" && <Button asChild size="sm" variant="outline"><a href={api.invoices.pdfUrl(p.id)} target="_blank" rel="noreferrer">Invoice</a></Button>}
                    {p.status === "approved" && (
                      <Button size="sm" variant="destructive" className="flex-1"
                        onClick={() => revoke.mutate(p)} disabled={revoke.isPending}>
                        <Undo2 className="mr-1 h-4 w-4" /> Revoke
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </Card>
          );
        })}
        {data?.length === 0 && (
          <div className="col-span-full">
            <EmptyState icon={CreditCard} title={status === "approved" ? "No payments received yet" : "No payments here"} description={status === "pending" ? "Orders appear after a customer submits payment proof in Telegram." : undefined} />
          </div>
        )}
      </div>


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
