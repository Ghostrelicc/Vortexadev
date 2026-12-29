import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, MessageSquare, ShoppingBag } from "lucide-react";
import { useState } from "react";
import { toast } from "@/lib/toast";
import { EmptyState } from "@/components/patterns/empty-state";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, formatDateTime, type PurchasedAccount, type PurchaseAction } from "@/lib/api";

export const Route = createFileRoute("/_authed/purchased-accounts")({
  head: () => ({ meta: [{ title: "Purchased accounts — ReignovaX VPN" }] }),
  component: PurchasedAccountsPage,
});

const actions = {
  hold: { label: "Hold access", detail: "Pause active accounts across their assigned nodes." },
  resume: { label: "Lift hold", detail: "Resume accounts held from Purchased accounts." },
  suspend: { label: "Suspend access", detail: "Disable active accounts across their assigned nodes." },
  unsuspend: { label: "Lift suspension", detail: "Resume accounts suspended from Purchased accounts." },
  cancel: { label: "Delete / cancel", detail: "Withdraw access for this purchase. The order and its accounts remain available to restore. Refunds are handled separately." },
  restore: { label: "Restore purchase", detail: "Return each account to its prior state. Expired accounts still require renewal." },
} satisfies Record<PurchaseAction, { label: string; detail: string }>;

function purchaseActions(purchase: PurchasedAccount): PurchaseAction[] {
  const states = new Set(purchase.accounts.map((account) => account.purchaseState));
  const active = purchase.accounts.some((account) => account.status === "active");
  const result: PurchaseAction[] = [];
  if (active) result.push("hold", "suspend");
  if (states.has("hold")) result.push("resume");
  if (states.has("suspend")) result.push("unsuspend");
  if (purchase.accounts.some((account) => account.purchaseState !== "cancel")) result.push("cancel");
  if (states.has("cancel")) result.push("restore");
  return result;
}

function StatusBadge({ status }: { status: string }) {
  const variant = status === "active" ? "success" : status === "held" || status === "pending" ? "warning"
    : status === "suspended" || status === "deleted" ? "destructive" : "outline";
  return <Badge variant={variant} className="capitalize">{status === "deleted" ? "Deleted" : status}</Badge>;
}

function PurchasedAccountsPage() {
  const [page, setPage] = useState(0);
  const [appeals, setAppeals] = useState(false);
  const [selected, setSelected] = useState<PurchasedAccount | null>(null);
  const [confirmation, setConfirmation] = useState<PurchaseAction | null>(null);
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["purchased-accounts", page, appeals],
    queryFn: () => api.purchases.list(page, appeals),
    refetchInterval: 15_000,
  });
  const detail = useQuery({
    queryKey: ["purchase-detail", selected?.id],
    queryFn: () => api.purchases.detail(selected!.id),
    enabled: !!selected,
    refetchInterval: 15_000,
  });
  const purchase = detail.data ?? selected;
  const mutation = useMutation({
    mutationFn: ({ id, action }: { id: string; action: PurchaseAction }) => api.purchases.act(id, action),
    onSuccess: async (result) => {
      await Promise.all(["purchased-accounts", "purchase-detail", "accounts"].map((key) =>
        qc.invalidateQueries({ queryKey: [key] })));
      if (result.accountIds?.length) {
        void import("@/lib/nodes-store").then(({ syncAccountToNodes }) => {
          for (const id of result.accountIds ?? []) syncAccountToNodes(id, { instant: true });
        });
      }
      setConfirmation(null);
      toast.success(result.changed ? `${result.changed} account${result.changed === 1 ? "" : "s"} updated` : "The purchase status is already up to date", { important: true });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const close = () => {
    if (mutation.isPending) return;
    setSelected(null);
    setConfirmation(null);
  };
  const filter = (value: boolean) => { setAppeals(value); setPage(0); };

  return <PageBody>
    <PageHeader icon={ShoppingBag} title="Purchased accounts"
      actions={<Button asChild variant="outline" size="sm"><Link to="/payments">Payments</Link></Button>} />
    <Card className="overflow-hidden">
      <div className="flex flex-wrap gap-2 border-b border-border p-4" aria-label="Purchase filters">
        <Button size="sm" variant={appeals ? "ghost" : "secondary"} aria-pressed={!appeals} onClick={() => filter(false)}>All purchases</Button>
        <Button size="sm" variant={appeals ? "secondary" : "ghost"} aria-pressed={appeals} onClick={() => filter(true)}><MessageSquare className="mr-2 size-4" />Pending appeals</Button>
      </div>
      {list.isPending && <p role="status" className="p-6 text-sm text-muted-foreground">Loading purchases…</p>}
      {list.isError && <div className="flex flex-wrap items-center gap-3 p-6">
        <p role="alert" className="text-sm">{list.data ? "Could not refresh purchases. Showing the last saved view." : "Purchases could not be loaded."}</p>
        <Button size="sm" variant="outline" onClick={() => void list.refetch()}>Retry</Button>
      </div>}
      {list.data?.items.length === 0 && <EmptyState inset icon={ShoppingBag} title={appeals ? "No pending appeals" : "No purchased accounts on this page"} />}
      <ul className="divide-y divide-border">
        {list.data?.items.map((item) => {
          const nodeCount = new Set(item.accounts.flatMap((account) => account.nodes.map((node) => node.id))).size;
          const protocols = [...new Set(item.accounts.map((account) => account.protocol.toUpperCase()))];
          const statuses = [...new Set(item.accounts.map((account) => account.status))];
          return <li key={item.id}>
            <button type="button" className="grid w-full gap-2 px-4 py-3 text-left hover:bg-muted/30 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_auto] sm:items-center"
              onClick={() => setSelected(item)}>
              <div className="min-w-0">
                <div className="truncate font-medium">{item.buyer || item.telegramId || "Buyer"}</div>
                <div className="truncate text-xs text-muted-foreground">{item.planName} · {item.id}</div>
              </div>
              <div className="text-sm text-muted-foreground">
                <div className="flex flex-wrap items-center gap-1.5">
                  {protocols.map((p) => <ProtocolBadge key={p} protocol={p} size="xs" />)}
                  <span className="text-xs text-muted-foreground">{nodeCount} {nodeCount === 1 ? "node" : "nodes"}</span>
                </div>
                {statuses.includes("deleted") && <div className="text-xs">Deleted by admin</div>}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
                {item.appealedAt && <Badge variant="warning">Appeal pending</Badge>}
                {list.isError ? <Badge variant="outline">Status unavailable</Badge>
                  : statuses.map((status) => <StatusBadge key={status} status={status} />)}
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
              </div>
            </button>
          </li>;
        })}
      </ul>
      {(page > 0 || list.data?.hasMore) && <div className="flex items-center justify-end gap-2 border-t border-border p-3">
        <Button size="sm" variant="outline" disabled={!page || list.isPending} onClick={() => setPage(page - 1)}><ChevronLeft className="size-4" />Previous</Button>
        <span className="px-2 text-xs text-muted-foreground">Page {page + 1}</span>
        <Button size="sm" variant="outline" disabled={!list.data?.hasMore} onClick={() => setPage(page + 1)}>Next<ChevronRight className="size-4" /></Button>
      </div>}
    </Card>
    <Dialog open={!!selected} onOpenChange={(open) => { if (!open) close(); }}>
      {purchase && <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{purchase.planName}</DialogTitle>
          <DialogDescription>{purchase.buyer || "Buyer"} · Telegram {purchase.telegramId || "—"} · {purchase.id}</DialogDescription>
        </DialogHeader>
        {purchase.appealedAt && <p className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
          <MessageSquare className="size-4 text-warning" /> Appeal submitted {formatDateTime(purchase.appealedAt)}
        </p>}
        {detail.isError && <div className="flex items-center justify-between gap-2 text-sm">
          <span role="alert">Could not refresh this purchase.</span><Button size="sm" variant="outline" onClick={() => void detail.refetch()}>Retry</Button>
        </div>}
        <ul className="max-h-[35vh] space-y-2 overflow-auto" aria-label="Accounts and assigned nodes">
          {purchase.accounts.map((account) => <li key={`${account.protocol}:${account.username}`} className="rounded-lg border border-border px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                <span className="break-all">{account.username}</span>
                <ProtocolBadge protocol={account.protocol} size="xs" />
              </span>
              <StatusBadge status={account.status} />
            </div>
            {account.remarks && <p className="mt-1 text-xs text-muted-foreground">{account.remarks}</p>}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {account.nodes.length ? account.nodes.map((node) => <Badge key={node.id} variant="outline">{node.name}</Badge>)
                : <span className="text-xs text-muted-foreground">No assigned nodes</span>}
            </div>
          </li>)}
        </ul>
        {confirmation ? <div className="rounded-lg border border-border bg-muted/20 p-3">
          <p className="text-sm font-semibold">{actions[confirmation].label}</p>
          <p className="mt-1 text-sm text-muted-foreground">{actions[confirmation].detail}</p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="outline" disabled={mutation.isPending} onClick={() => setConfirmation(null)}>Back</Button>
            <Button type="button" size="sm" variant={confirmation === "cancel" ? "destructive" : "default"} disabled={mutation.isPending || detail.isError}
              onClick={() => mutation.mutate({ id: purchase.id, action: confirmation })}>
              {mutation.isPending ? "Saving…" : `Confirm: ${actions[confirmation].label}`}
            </Button>
          </div>
        </div> : <DialogFooter className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          {purchaseActions(purchase).map((action) => <Button key={action} type="button" size="sm" variant={action === "cancel" ? "destructive" : "outline"}
            disabled={detail.isPending || detail.isError} onClick={() => setConfirmation(action)}>{actions[action].label}</Button>)}
        </DialogFooter>}
      </DialogContent>}
    </Dialog>
  </PageBody>;
}
