// Per-invoice revenue splits so per-node earnings reflect exactly which
// combo (e.g. vless:ws on Dubai + vmess:xhttp on Singapore) contributed
// each dollar of the sale. Falls back to hash-based node attribution
// when no split is recorded.

export interface SplitLine {
  nodeId: string;
  combo: string;    // e.g. "vless:ws", "ssh", "zivpn"
  cents: number;    // cents of this invoice attributed to this (node, combo)
}

export interface InvoiceSplit {
  invoiceId: string;
  lines: SplitLine[];
  totalCents: number;
  savedAt: number;
}

const KEY = "grvpn.invoiceSplits.v1";

function read(): Record<string, InvoiceSplit> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) as Record<string, InvoiceSplit> : {};
  } catch { return {}; }
}
function write(all: Record<string, InvoiceSplit>) {
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {}
}

export function getSplit(invoiceId: string): InvoiceSplit | null {
  return read()[invoiceId] ?? null;
}
export function listSplits(): InvoiceSplit[] {
  return Object.values(read());
}
export function saveSplit(s: InvoiceSplit) {
  const all = read();
  all[s.invoiceId] = { ...s, savedAt: Date.now() };
  write(all);
}
export function deleteSplit(invoiceId: string) {
  const all = read();
  delete all[invoiceId];
  write(all);
}

// Distribute an invoice's real amountCents across the recorded split lines,
// scaling proportionally so the sum always matches the actual invoice amount
// (guards against pricing drift between when the split was planned and when
// the invoice was raised).
export function distribute(invoiceCents: number, split: InvoiceSplit): SplitLine[] {
  const sum = split.lines.reduce((a, l) => a + l.cents, 0);
  if (sum <= 0) return [];
  const scale = invoiceCents / sum;
  return split.lines.map((l) => ({ ...l, cents: Math.round(l.cents * scale) }));
}
