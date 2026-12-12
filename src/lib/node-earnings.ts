import type { Account, Invoice, InvoiceFunding } from "./api";

export type EarningsScope = { nodes?: string[]; restricted?: boolean; earningsNodeHistory?: string[] };

const unique = (ids: readonly string[]) => [...new Set(ids.map((id) => id.trim()).filter(Boolean))];

export function retainEarningsHistory(previous: EarningsScope | undefined, next: EarningsScope): string[] {
  return unique([...(previous?.earningsNodeHistory ?? []), ...(previous?.restricted === false ? [] : previous?.nodes ?? []), ...(next.earningsNodeHistory ?? []), ...(next.restricted === false ? [] : next.nodes ?? [])]);
}

export function earningsAssignment(scope: EarningsScope, nodes: readonly { id: string; uuid?: string }[]): { kind: "node" | "shared" | "unassigned"; nodeIds: string[] } {
  const canonical = (id: string) => nodes.find((node) => node.id === id || node.uuid === id)?.id ?? id;
  const current = unique((scope.restricted === false ? [] : scope.nodes ?? []).map(canonical));
  const history = unique([...(scope.earningsNodeHistory ?? []), ...current].map(canonical));
  if (history.length > 1) return { kind: "shared", nodeIds: history };
  if (current.length === 1 && nodes.some((node) => node.id === current[0])) return { kind: "node", nodeIds: current };
  return { kind: "unassigned", nodeIds: [] };
}

export function invoiceFunding(invoice: Invoice): InvoiceFunding {
  if (invoice.funding) return invoice.funding;
  const amount = Math.max(0, Number(invoice.amountCents) || 0);
  const method = invoice.method;
  const cash = ["manual", "bank", "crypto_usdt", "stripe"].includes(method);
  return {
    cashCents: cash ? amount : 0,
    paidTopupCents: method === "topup" ? amount : 0,
    giftedTopupCents: method === "gift" ? amount : 0,
    pointsCents: method === "points" ? amount : 0,
    pointsUsed: 0,
    prepaidCents: method === "prepaid" ? amount : 0,
    unclassifiedCents: !cash && !["topup", "gift", "points", "prepaid"].includes(method) ? amount : 0,
  };
}

export function addInvoiceFunding(totals: InvoiceFunding, value: InvoiceFunding): InvoiceFunding {
  return {
    cashCents: totals.cashCents + value.cashCents,
    paidTopupCents: totals.paidTopupCents + value.paidTopupCents,
    giftedTopupCents: totals.giftedTopupCents + value.giftedTopupCents,
    pointsCents: totals.pointsCents + value.pointsCents,
    pointsUsed: totals.pointsUsed + value.pointsUsed,
    prepaidCents: totals.prepaidCents + value.prepaidCents,
    unclassifiedCents: totals.unclassifiedCents + value.unclassifiedCents,
  };
}

export const EMPTY_INVOICE_FUNDING: InvoiceFunding = {
  cashCents: 0, paidTopupCents: 0, giftedTopupCents: 0, pointsCents: 0,
  pointsUsed: 0, prepaidCents: 0, unclassifiedCents: 0,
};

export function invoiceNodeResolver(accounts: Account[], nodes: readonly { id: string; uuid?: string }[], scopeOf: (account: Account) => EarningsScope) {
  const orders = new Map<string, Account[]>();
  const customers = new Map<string, Account[]>();
  for (const account of accounts) {
    if (account.paymentOrderId) {
      const group = orders.get(account.paymentOrderId) ?? [];
      group.push(account);
      orders.set(account.paymentOrderId, group);
    } else if (account.telegramId) {
      const group = customers.get(account.telegramId) ?? [];
      group.push(account);
      customers.set(account.telegramId, group);
    }
  }
  return (invoice: Invoice) => {
    const linked = orders.get(invoice.id);
    if (invoice.deliveryNodeIds?.length) {
      const history = linked?.flatMap((account) => retainEarningsHistory(undefined, scopeOf(account))) ?? [];
      return earningsAssignment({ nodes: invoice.deliveryNodeIds, earningsNodeHistory: history }, nodes);
    }
    const legacy = customers.get(invoice.telegramId ?? "") ?? [];
    const candidates = linked ?? legacy.filter((account) => invoice.planId && account.planId === invoice.planId && (
      !invoice.accountUsername || account.username === invoice.accountUsername
    ));
    const assignments = candidates.map((account) => earningsAssignment(scopeOf(account), nodes));
    if (assignments.some((assignment) => assignment.kind === "unassigned")) return earningsAssignment({}, nodes);
    return earningsAssignment({ nodes: assignments.flatMap((assignment) => assignment.nodeIds) }, nodes);
  };
}

export function monthNicUsage(rows: readonly { t: string; nicRxBytes?: number; nicTxBytes?: number }[], limitGiB: number, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const used = rows.reduce((total, row) => row.t.slice(0, 7) === month && Date.parse(row.t) <= now.getTime() ? total + Math.max(0, Number(row.nicRxBytes) || 0) + Math.max(0, Number(row.nicTxBytes) || 0) : total, 0);
  const limit = Math.max(0, Number(limitGiB) || 0) * 1024 ** 3;
  return { used, limit, remaining: limit ? Math.max(0, limit - used) : null };
}
