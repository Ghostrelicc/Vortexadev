// Shared building blocks for the redesigned Wallet dashboard.
// Every wallet section reuses the same visual language: BigStatCard, LedgerTable,
// PeriodPicker, DrilldownDialog, RankingsDialog and InvoiceDialog live here.

import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  Clock, ChevronRight, TrendingUp, TrendingDown, FileText, Download, Mail, Sparkles, Trophy, Calendar,
} from "lucide-react";
import { Inbox, Package, Receipt, Users } from "lucide-react";
import { EmptyState } from "@/components/patterns/empty-state";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, formatDateTime, formatMoney, type Invoice, type Account } from "@/lib/api";
import { toast } from "@/lib/toast";

// ─── Types ──────────────────────────────────────────────────────────────────
export type Track = "money" | "prepaid" | "points";
export type PeriodKey =
  | { kind: "preset"; preset: "hour" | "day" | "week" | "month" | "year" | "all" }
  | { kind: "exact"; unit: "hour" | "day" | "month" | "year"; iso: string };
export type PresetKey = "hour" | "day" | "week" | "month" | "year" | "all";
export const PRESET: PeriodKey = { kind: "preset", preset: "month" };

// Wallet-facing user row — merges balances (from wallet.summary.users) with
// the display name (from bot.users). Every section takes this shape so it
// never has to reach for two separate lookups.
export interface WalletUser {
  telegramId: string;
  telegramName?: string;
  points: number;
  moneyCents: number;
  prepaidCount: number;
}

export interface Tx {
  id: number | string; ts: string; telegram_id: string; track: string;
  delta: number; balance_after: number; kind: string; ref: string; note: string; admin_actor: string;
}

// ─── Classification helpers ────────────────────────────────────────────────
//
// These predicates decide which "adjustment" bucket a wallet transaction
// belongs in (Gift / Coupon / Redeem code / Welcome bonus / Referral). Two
// hard rules govern them:
//
//   1. Never sweep a real cash top-up into a free-adjustment bucket. Prior
//      revisions matched on bare words like `admin` or `manual`, which are
//      exactly the words that appear in legitimate admin-confirmed cash
//      top-ups ("manually verified bank transfer", "admin approved
//      payment"). Real revenue would then be silently reclassified as a
//      "gift" and vanish from revenue analytics. We now require an explicit
//      gift-ish token AND, for anything that isn't `kind === "gift"`, a
//      matching t.kind — so free-text notes can never smuggle a real cash
//      row into the gift bucket.
//
//   2. Buckets are mutually exclusive. Every predicate delegates to a
//      single `classify()` that returns exactly one label in priority order
//      (referral → welcome → redeem → coupon → gift). This eliminates the
//      previous double-count where a "welcome bonus" was counted as BOTH a
//      welcome and a gift, or "coupon redeem code" was counted as BOTH a
//      coupon and a redeem code — which corrupted any dashboard that
//      summed multiple adjustment buckets together.
//
// Patterns are anchored with \b word boundaries so we don't accidentally
// match "code" inside "auth code" / "transaction code" / product names, or
// "bonus" inside unrelated strings.

// Tokens must appear in t.kind (the structured field), not free-text notes,
// unless explicitly noted. This keeps user-facing note wording from ever
// deciding revenue-vs-adjustment classification.
const REFERRAL_KIND_RE = /\b(refer(?:r|ee|ral|rer)?|invit(?:e|ed|es|ation)?)\b/i;
const WELCOME_KIND_RE  = /\b(welcome(?:[-_ ]?bonus)?|signup[-_ ]?bonus|first[-_ ]?start)\b/i;
const REDEEM_KIND_RE   = /\b(redeem|redemption|gift[-_ ]?code)\b/i;
const COUPON_KIND_RE   = /\b(coupon|promo|discount)\b/i;
// Gift needs an explicit gift-ish token — `admin`/`manual` on their own are
// too broad (they legitimately appear in real cash top-up notes) and are
// deliberately excluded from this list.
const GIFT_TOKEN_RE    = /\b(gift|bonus|goodwill|comp)\b/i;

type TxBucket = "referral" | "welcome" | "redeem" | "coupon" | "gift" | "other";

function classify(t: Tx): TxBucket {
  const kind = (t.kind || "").toLowerCase();
  const kindHaystack = `${t.kind || ""}`;

  // Priority order matters — the first match wins, so no transaction can
  // ever appear in two buckets at once.
  if (kind === "referral" || REFERRAL_KIND_RE.test(kindHaystack)) return "referral";
  if (kind === "welcome"  || WELCOME_KIND_RE.test(kindHaystack))  return "welcome";
  if (kind === "redeem"   || REDEEM_KIND_RE.test(kindHaystack))   return "redeem";
  if (kind === "coupon"   || COUPON_KIND_RE.test(kindHaystack))   return "coupon";

  // Gift bucket: either the structured kind is literally "gift", or an
  // admin manually credited the user AND the kind explicitly says so. We
  // deliberately do NOT scan t.note / t.ref for gift tokens — a real cash
  // top-up's note is not allowed to redirect the row into the gift bucket.
  if (kind === "gift") return "gift";
  if (t.admin_actor && GIFT_TOKEN_RE.test(kindHaystack)) return "gift";

  return "other";
}

export function isReferral(t: Tx)      { return classify(t) === "referral"; }
export function isWelcomeBonus(t: Tx)  { return classify(t) === "welcome"; }
export function isRedeemCode(t: Tx)    { return classify(t) === "redeem"; }
export function isCoupon(t: Tx)        { return classify(t) === "coupon"; }
export function isGift(t: Tx)          { return classify(t) === "gift"; }


export function extractInvoiceRef(t: Tx): string | null {
  // wallet_txns stores several ref/note formats. Only "order:{paymentId}"
  // (and its variants like "order:{paymentId}:{planId}") maps to a real
  // invoice number (INV-{paymentId}) in the /invoices table.
  // Backwards-compat: also accept a pre-formatted INV-XXX literal.
  const src = `${t.ref} ${t.note}`;
  const order = src.match(/order[:#]([A-Za-z0-9]+)/i);
  if (order) return `INV-${order[1]}`.toUpperCase();
  const inv = src.match(/INV[-_]?[A-Za-z0-9]+/i);
  return inv ? inv[0].toUpperCase().replace(/_/g, "-") : null;
}

// ─── Period filter ─────────────────────────────────────────────────────────
export const PERIOD_LABEL: Record<PresetKey, string> = {
  hour: "Last hour", day: "Last 24 hours", week: "Last 7 days",
  month: "Last 30 days", year: "Last 365 days", all: "All time",
};
export function periodBounds(k: PeriodKey): [number, number] {
  const now = Date.now();
  const H = 3_600_000;
  if (k.kind === "preset") {
    if (k.preset === "all") return [0, now];
    const spans: Record<Exclude<PresetKey, "all">, number> = {
      hour: H, day: 24 * H, week: 7 * 24 * H, month: 30 * 24 * H, year: 365 * 24 * H,
    };
    return [now - spans[k.preset], now];
  }
  const d = new Date(k.iso);
  if (isNaN(d.getTime())) return [0, now];
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate(), hr = d.getHours();
  if (k.unit === "hour") { const from = new Date(y, m, day, hr).getTime(); return [from, from + H]; }
  if (k.unit === "day")  { const from = new Date(y, m, day).getTime(); return [from, from + 24 * H]; }
  if (k.unit === "month"){ return [new Date(y, m, 1).getTime(), new Date(y, m + 1, 1).getTime()]; }
  return [new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime()];
}
export function inPeriod(ts: string, k: PeriodKey) {
  if (k.kind === "preset" && k.preset === "all") return true;
  const [from, to] = periodBounds(k);
  const t = new Date(ts).getTime();
  return t >= from && t < to;
}
export function previousBounds(k: PeriodKey): [number, number] {
  if (k.kind === "preset" && k.preset === "all") return [0, 0];
  const [from, to] = periodBounds(k);
  const span = to - from;
  return [from - span, from];
}
export function inPrevious(ts: string, k: PeriodKey) {
  if (k.kind === "preset" && k.preset === "all") return false;
  const [f, t] = previousBounds(k);
  const ms = new Date(ts).getTime();
  return ms >= f && ms < t;
}

// Bucket size (in ms) suitable for the current period — used by charts.
export function bucketMs(k: PeriodKey): number {
  const H = 3_600_000;
  if (k.kind === "preset") {
    switch (k.preset) {
      case "hour": return 60_000;              // 1 min
      case "day":  return H;                   // 1 hour
      case "week": return 6 * H;               // 6 hours
      case "month": return 24 * H;             // 1 day
      case "year": return 7 * 24 * H;          // 1 week
      case "all":  return 30 * 24 * H;         // ~1 month
    }
  }
  if (k.unit === "hour")  return 5 * 60_000;   // 5 min
  if (k.unit === "day")   return H;            // 1 hour
  if (k.unit === "month") return 24 * H;       // 1 day
  return 30 * 24 * H;                          // year → month
}
export function periodTitle(k: PeriodKey): string {
  if (k.kind === "preset") return PERIOD_LABEL[k.preset];
  const d = new Date(k.iso);
  if (k.unit === "hour")  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" });
  if (k.unit === "day")   return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  if (k.unit === "month") return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  return String(d.getFullYear());
}

// ─── Formatting ────────────────────────────────────────────────────────────
export function fmt(track: Track, n: number) {
  const abs = Math.abs(n);
  if (track === "money") return formatMoney(abs);
  if (track === "prepaid") return `${abs}×`;
  return `${abs.toLocaleString()} pts`;
}
export function tgLink(name: string | undefined, id: string) {
  const clean = (name || "").trim().replace(/^@/, "");
  if (clean && /^[a-zA-Z0-9_]{4,}$/.test(clean)) return `https://t.me/${clean}`;
  return `tg://user?id=${id}`;
}

// In-app deep link to the Users page, auto-expanding the given telegram id.
// Prefer this in wallet ledgers so admins land on the user profile / logs.
export function userProfileLink(id: string) {
  return `/users?tg=${encodeURIComponent(id)}`;
}

// ─── Period picker ─────────────────────────────────────────────────────────
export function PeriodPicker({ value, onChange, presets }: {
  value: PeriodKey; onChange: (v: PeriodKey) => void;
  presets?: PresetKey[];
}) {
  const presetVal = value.kind === "preset" ? value.preset : "__exact__";
  const allowed = presets && presets.length > 0
    ? presets
    : (Object.keys(PERIOD_LABEL) as PresetKey[]);
  const exact = value.kind === "exact" ? value : { kind: "exact" as const, unit: "day" as const, iso: new Date().toISOString() };
  const isoFor = (unit: "hour" | "day" | "month" | "year", iso: string) => {
    const d = new Date(iso); if (isNaN(d.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    const y = d.getFullYear(), m = pad(d.getMonth() + 1), day = pad(d.getDate()), h = pad(d.getHours());
    if (unit === "hour")  return `${y}-${m}-${day}T${h}:00`;
    if (unit === "day")   return `${y}-${m}-${day}`;
    if (unit === "month") return `${y}-${m}`;
    return String(y);
  };
  const inputType = exact.unit === "hour" ? "datetime-local" : exact.unit === "day" ? "date" : exact.unit === "month" ? "month" : "number";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Select value={presetVal} onValueChange={(v) => {
        if (v === "__exact__") onChange(exact);
        else onChange({ kind: "preset", preset: v as PresetKey });
      }}>
        <SelectTrigger className="h-9 w-[160px]">
          <Clock className="mr-1.5 h-3.5 w-3.5 text-muted-foreground" />
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {allowed.map(k => (
            <SelectItem key={k} value={k}>{PERIOD_LABEL[k]}</SelectItem>
          ))}
          <SelectItem value="__exact__">Exact date…</SelectItem>
        </SelectContent>
      </Select>
      {value.kind === "exact" && (
        <>
          <Select value={value.unit} onValueChange={(u) => onChange({ ...value, unit: u as any })}>
            <SelectTrigger className="h-9 w-[110px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="hour">Hour</SelectItem>
              <SelectItem value="day">Day</SelectItem>
              <SelectItem value="month">Month</SelectItem>
              <SelectItem value="year">Year</SelectItem>
            </SelectContent>
          </Select>
          <div className="relative">
            <Calendar className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type={inputType}
              value={value.unit === "year" ? String(new Date(value.iso).getFullYear()) : isoFor(value.unit, value.iso)}
              min={value.unit === "year" ? 2020 : undefined}
              onChange={(e) => {
                const v = e.target.value; if (!v) return;
                let iso = value.iso;
                if (value.unit === "hour") iso = new Date(v).toISOString();
                else if (value.unit === "day") iso = new Date(v + "T00:00").toISOString();
                else if (value.unit === "month") iso = new Date(v + "-01T00:00").toISOString();
                else iso = new Date(`${v}-01-01T00:00`).toISOString();
                onChange({ ...value, iso });
              }}
              className="h-9 w-[180px] rounded-md border border-border/60 bg-background/40 pl-7 pr-2 text-xs"
            />
          </div>
        </>
      )}
    </div>
  );
}

// ─── Big stat card (clickable) ─────────────────────────────────────────────
/** Map the wallet's tone utility class onto a tile tone so every wallet card
 *  carries the same tinted identity as the dashboard stat tiles. */
function tileToneFromClass(tone: string): "primary" | "success" | "warning" | "destructive" | "info" | "muted" {
  if (tone.includes("success")) return "success";
  if (tone.includes("warning")) return "warning";
  if (tone.includes("destructive")) return "destructive";
  if (tone.includes("info")) return "info";
  if (tone.includes("muted")) return "muted";
  return "primary";
}

export function BigStatCard({
  Icon, tone, label, value, sub, trend, onClick, badge,
}: {
  Icon: any; tone: string; label: string; value: string; sub?: string;
  trend?: number; onClick?: () => void; badge?: string;
}) {
  const tileTone = tileToneFromClass(tone);
  return (
    <button
      onClick={onClick}
      className={`tone-${tileTone} group relative flex min-w-0 flex-col overflow-hidden rounded-xl p-4 text-left stat-tile`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-[color-mix(in_oklab,var(--tile-tone)_11%,transparent)]"
          >
            <Icon className="h-3.5 w-3.5 text-[color:var(--tile-tone)]" />
          </span>
          <span className="truncate text-caption font-medium text-muted-foreground">{label}</span>
        </div>
        {badge && <Badge variant="outline" className="shrink-0 text-micro">{badge}</Badge>}
        {typeof trend === "number" && trend !== 0 && (
          <span className={`mono flex shrink-0 items-center gap-0.5 text-xs ${trend > 0 ? "text-success" : "text-destructive"}`}>
            {trend > 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
            {Math.abs(trend)}%
          </span>
        )}
      </div>
      <div className="mt-2.5 truncate font-mono text-[1.4rem] font-semibold leading-none tabular-nums text-foreground">{value}</div>
      <div className="mt-1.5 flex items-center justify-between gap-2 text-caption text-muted-foreground">
        <span className="truncate">{sub || " "}</span>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-40 transition group-hover:translate-x-0.5 group-hover:opacity-80" />
      </div>
    </button>
  );
}

// ─── Collapsible stat grid ────────────────────────────────────────────────
// Wraps a set of BigStatCards so a section shows a compact 3-tile summary by
// default, with an "Expand" toggle to reveal the rest. Keeps every section's
// primary KPIs above the fold and lets operators drill in on demand.
export function CollapsibleStatGrid({
  title, subtitle, summary, children, defaultOpen = false,
}: {
  title?: string;
  subtitle?: string;
  summary?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const arr = Array.isArray(children) ? children : [children];
  const total = arr.length;
  return (
    <Card className="p-4">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left transition hover:bg-muted/40"
      >
        <div className="min-w-0">
          <div className="font-display text-sm font-semibold tracking-tight">{title ?? "Detailed stats"}</div>
          {subtitle && <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {summary && <div className="hidden text-xs text-muted-foreground sm:block">{summary}</div>}
          <Badge variant="outline" className="text-xs">{open ? "Hide" : `Expand · ${total}`}</Badge>
          <ChevronRight className={`h-4 w-4 text-muted-foreground transition ${open ? "rotate-90" : ""}`} />
        </div>
      </button>
      {open && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {children}
        </div>
      )}
    </Card>
  );
}

// ─── Ledger table ─────────────────────────────────────────────────────────
// Renders any Tx list with before/after, kind badge, method (derived from ref/note),
// status pill and a clickable invoice chip. Same shape used everywhere.
export function LedgerTable({
  rows, track, userMap, findInvoice, onOpenInvoice, maxRows = 500,
}: {
  rows: Tx[]; track: Track;
  userMap: Map<string, WalletUser>;
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (i: Invoice) => void;
  maxRows?: number;
}) {
  if (rows.length === 0) {
    return <EmptyState inset icon={Receipt} title="No transactions recorded" description="Wallet movements appear here as soon as one is recorded." />;
  }
  return (
    <Table>
      <TableHeader className="sticky top-0 bg-card">
        <TableRow>
          <TableHead>When</TableHead>
          <TableHead>User</TableHead>
          <TableHead>Kind</TableHead>
          <TableHead>Method / source</TableHead>
          <TableHead className="text-right">Before</TableHead>
          <TableHead className="text-right">Change</TableHead>
          <TableHead className="text-right">After</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Invoice</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.slice(0, maxRows).map((t) => {
          const bu = userMap.get(t.telegram_id);
          const invRef = extractInvoiceRef(t);
          const inv = invRef ? findInvoice(invRef) : undefined;
          const before = t.balance_after - t.delta;
          const method = deriveMethod(t);
          const status = deriveStatus(t);
          return (
            <TableRow key={`${t.track}-${t.id}`}>
              <TableCell className="mono whitespace-nowrap text-xs">{formatDateTime(t.ts)}</TableCell>
              <TableCell>
                <a href={userProfileLink(t.telegram_id)}
                  className="mono text-xs text-primary hover:underline">
                  {bu?.telegramName || t.telegram_id}
                </a>
              </TableCell>
              <TableCell><Badge variant="outline" className="text-xs">{t.kind}</Badge></TableCell>
              <TableCell className="text-xs text-muted-foreground">{method}</TableCell>
              <TableCell className="mono text-right tabular-nums text-xs text-muted-foreground">{fmt(track, before)}</TableCell>
              <TableCell className={`mono text-right tabular-nums text-xs font-semibold ${t.delta >= 0 ? "text-success" : "text-destructive"}`}>
                {t.delta >= 0 ? "+" : ""}{fmt(track, t.delta)}
              </TableCell>
              <TableCell className="mono text-right tabular-nums text-xs">{fmt(track, t.balance_after)}</TableCell>
              <TableCell>
                <span className={`mono text-xs rounded px-1.5 py-0.5 border ${
                  status === "approved" ? "border-success/40 bg-success/10 text-success" :
                  status === "pending"  ? "border-warning/40 bg-warning/10 text-warning" :
                                          "border-border/50 bg-background/40 text-muted-foreground"
                }`}>{status}</span>
              </TableCell>
              <TableCell>
                {invRef ? (
                  <button onClick={() => inv && onOpenInvoice(inv)} disabled={!inv}
                    className="mono text-xs rounded border border-primary/40 bg-primary/5 px-1.5 py-0.5 text-primary hover:bg-primary/10 disabled:opacity-40">
                    <FileText className="mr-1 inline h-3 w-3" />{invRef}
                  </button>
                ) : (
                  <span className="text-xs text-muted-foreground truncate max-w-[160px] inline-block">{t.note || t.ref || "—"}</span>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
function deriveMethod(t: Tx): string {
  const s = `${t.kind} ${t.note} ${t.ref}`.toLowerCase();
  if (isReferral(t)) return "Referral";
  if (isRedeemCode(t)) return "Redeem code";
  if (isCoupon(t)) return "Coupon";
  if (isGift(t)) return `Admin gift${t.admin_actor ? ` · ${t.admin_actor}` : ""}`;
  if (/stripe/.test(s)) return "Stripe";
  if (/crypto|usdt/.test(s)) return "Crypto";
  if (/bank/.test(s)) return "Bank transfer";
  if (/wallet|topup|top-?up/.test(s)) return "Top-up wallet";
  if (/points?/.test(s)) return "Points";
  return t.admin_actor ? `Manual · ${t.admin_actor}` : "—";
}
function deriveStatus(t: Tx): string {
  const s = `${t.kind} ${t.note}`.toLowerCase();
  if (/pending/.test(s)) return "pending";
  if (/reject|fail/.test(s)) return "rejected";
  return "approved";
}

// ─── Drilldown dialog ──────────────────────────────────────────────────────
// Every stat card opens this — passes only the rows that belong to that card.
export function DrilldownDialog({
  open, onOpenChange, title, description, rows, track, userMap, findInvoice, onOpenInvoice,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string; description?: string;
  rows: Tx[]; track: Track;
  userMap: Map<string, WalletUser>;
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (i: Invoice) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
          <span>{rows.length} record{rows.length === 1 ? "" : "s"}</span>
          <Badge variant="outline" className="text-xs">Scoped to this card only</Badge>
        </div>
        <div className="max-h-[65vh] overflow-auto rounded border border-border/60">
          <LedgerTable rows={rows.slice().sort((a, b) => b.ts.localeCompare(a.ts))} track={track}
            userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Rankings dialog ───────────────────────────────────────────────────────
export interface RankRow {
  tgId: string;
  balance: number;
  added: number;
  used: number;
  count: number;
  last: string;
  plans?: number;
  invoices?: number;
  extra?: Record<string, number>;
}
export function RankingsDialog({
  open, onOpenChange, title, rows, track, userMap, extraColumns = [],
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  rows: RankRow[];
  track: Track;
  userMap: Map<string, WalletUser>;
  extraColumns?: { key: string; label: string; render?: (r: RankRow) => string }[];
}) {
  const [search, setSearch] = useState("");
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(r => {
      const bu = userMap.get(r.tgId);
      return r.tgId.includes(q) || (bu?.telegramName || "").toLowerCase().includes(q);
    });
  }, [rows, search, userMap]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Trophy className="h-5 w-5 text-warning" /> {title}
          </DialogTitle>
          <DialogDescription>All users ranked · {rows.length} total</DialogDescription>
        </DialogHeader>
        <input value={search} onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by username or Telegram ID"
          className="mb-2 h-9 w-full rounded-md border border-border/60 bg-background/40 px-3 text-xs" />
        <div className="max-h-[62vh] overflow-auto rounded border border-border/60">
          <Table>
            <TableHeader className="sticky top-0 bg-card">
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>User</TableHead>
                <TableHead className="text-right">Balance</TableHead>
                <TableHead className="text-right">Added</TableHead>
                <TableHead className="text-right">Used</TableHead>
                <TableHead className="text-right">Plans</TableHead>
                <TableHead className="text-right">Invoices</TableHead>
                <TableHead className="text-right">Txns</TableHead>
                {extraColumns.map(c => <TableHead key={c.key} className="text-right">{c.label}</TableHead>)}
                <TableHead>Last</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((r, i) => {
                const bu = userMap.get(r.tgId);
                return (
                  <TableRow key={r.tgId}>
                    <TableCell className="mono text-xs text-muted-foreground">#{i + 1}</TableCell>
                    <TableCell>
                      <a href={userProfileLink(r.tgId)} className="text-xs text-primary hover:underline">
                        {bu?.telegramName || r.tgId}
                      </a>
                      <div className="mono text-xs text-muted-foreground">{r.tgId}</div>
                    </TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{fmt(track, r.balance)}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-success">{fmt(track, r.added)}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs text-destructive">{fmt(track, r.used)}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{r.plans ?? 0}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{r.invoices ?? 0}</TableCell>
                    <TableCell className="mono text-right tabular-nums text-xs">{r.count}</TableCell>
                    {extraColumns.map(c => (
                      <TableCell key={c.key} className="mono text-right tabular-nums text-xs">
                        {c.render ? c.render(r) : (r.extra?.[c.key] ?? 0).toLocaleString()}
                      </TableCell>
                    ))}
                    <TableCell className="mono text-xs">{r.last ? formatDateTime(r.last) : "—"}</TableCell>
                  </TableRow>
                );
              })}
              {filtered.length === 0 && (
                <TableRow><TableCell colSpan={9 + extraColumns.length} className="py-6"><EmptyState inset icon={Users} title="No users match" description="Adjust the search or filters to widen the result set." className="border-0 bg-transparent" /></TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Top 5 card ────────────────────────────────────────────────────────────
export function TopUsersCard({
  rows, track, userMap, title, onViewAll,
}: {
  rows: RankRow[]; track: Track;
  userMap: Map<string, WalletUser>;
  title: string;
  onViewAll: () => void;
}) {
  const top5 = rows.slice(0, 5);
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between">
        <div className="font-display text-sm font-semibold flex items-center gap-2">
          <Trophy className="h-4 w-4 text-warning" /> {title}
        </div>
        <Button size="sm" variant="ghost" className="text-xs" onClick={onViewAll}>
          View all <ChevronRight className="ml-0.5 h-3 w-3" />
        </Button>
      </div>
      <div className="space-y-1.5">
        {top5.length === 0 && (
          <div className="rounded border border-dashed border-border/40 py-6 text-center text-xs text-muted-foreground">
            No activity yet.
          </div>
        )}
        {top5.map((row, i) => {
          const bu = userMap.get(row.tgId);
          return (
            <div key={row.tgId} className="flex items-center gap-2 rounded-lg border border-border/40 bg-background/40 px-3 py-2">
              <div className={`mono grid h-7 w-7 place-items-center rounded-md text-xs font-bold ${
                i === 0 ? "bg-warning/20 text-warning" : "bg-muted/40 text-muted-foreground"
              }`}>#{i + 1}</div>
              <div className="min-w-0 flex-1">
                <a href={userProfileLink(row.tgId)}
                  className="block truncate text-xs font-medium hover:text-primary">
                  {bu?.telegramName || row.tgId}
                </a>
                <div className="mono text-xs text-muted-foreground">
                  {row.tgId} · bal {fmt(track, row.balance)}
                </div>
              </div>
              <div className="text-right">
                <div className="mono text-sm font-semibold tabular-nums text-success">{fmt(track, row.added)}</div>
                <div className="mono text-xs text-muted-foreground">{row.count} txns · {row.plans ?? 0} plans</div>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// ─── Invoice dialog ────────────────────────────────────────────────────────
export function InvoiceDialog({
  invoice, onClose, userMap,
}: { invoice: Invoice | null; onClose: () => void; userMap: Map<string, WalletUser> }) {
  const send = useMutation({
    mutationFn: (via: "email" | "telegram") => api.invoices.send(invoice!.id, via),
    onSuccess: (_r, via) => toast.success(`Invoice sent via ${via}`, { important: true }),
    onError: (e: any) => toast.error(e?.message || "Failed to send invoice"),
  });
  const bu = invoice?.telegramId ? userMap.get(invoice.telegramId) : undefined;
  return (
    <Dialog open={!!invoice} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        {invoice && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <FileText className="h-5 w-5 text-primary" /> {invoice.number}
              </DialogTitle>
              <DialogDescription>{invoice.planName} · issued {formatDateTime(invoice.issuedAt)}</DialogDescription>
            </DialogHeader>
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3">
                <InvField label="Amount" value={formatMoney(invoice.amountCents)} tone="text-success" />
                <InvField label="Payment method" value={invoice.method || "—"} />
                <InvField label="Issued" value={formatDateTime(invoice.issuedAt)} />
                <InvField label="Paid" value={invoice.paidAt ? formatDateTime(invoice.paidAt) : "—"} />
              </div>
              <div className="rounded-lg border border-border/50 bg-background/40 p-3">
                <div className="text-micro font-medium text-muted-foreground">Customer</div>
                <div className="mt-1 text-sm">{bu?.telegramName || invoice.username || "—"}</div>
                <div className="mono text-xs text-muted-foreground">{invoice.telegramId || "—"}</div>
              </div>
            </div>
            <DialogFooter className="gap-2 sm:gap-2">
              <Button variant="outline" size="sm" onClick={() => send.mutate("email")} disabled={send.isPending}>
                <Mail className="mr-1.5 h-3.5 w-3.5" /> Email
              </Button>
              <Button variant="outline" size="sm" onClick={() => send.mutate("telegram")} disabled={send.isPending}>
                <Sparkles className="mr-1.5 h-3.5 w-3.5" /> Telegram
              </Button>
              <a href={invoice.pdfUrl} target="_blank" rel="noreferrer" className="inline-flex">
                <Button size="sm"><Download className="mr-1.5 h-3.5 w-3.5" /> Download PDF</Button>
              </a>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
function InvField({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg border border-border/50 bg-background/40 p-3">
      <div className="text-micro font-medium text-muted-foreground">{label}</div>
      <div className={`mono mt-0.5 text-sm font-semibold tabular-nums ${tone || ""}`}>{value}</div>
    </div>
  );
}

// ─── Section header ────────────────────────────────────────────────────────
export function SectionHeader({
  Icon, tone, title, sub, period, setPeriod, stats, presets, exportRows,
}: {
  Icon: any; tone: string; title: string; sub: string;
  period: PeriodKey; setPeriod: (p: PeriodKey) => void;
  stats?: { label: string; value: string; tone?: string }[];
  presets?: PresetKey[];
  exportRows?: { rows: Tx[]; track: Track; userMap: Map<string, WalletUser> };
}) {
  const headTone = tileToneFromClass(tone);
  return (
    <Card className="p-5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 sm:flex sm:flex-wrap">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={`tone-${headTone} grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-[color-mix(in_oklab,var(--tile-tone)_24%,transparent)] bg-[color-mix(in_oklab,var(--tile-tone)_12%,transparent)]`}
          >
            <Icon className="h-5 w-5 text-[color:var(--tile-tone)]" />
          </span>
          <div className="min-w-0">
            <div className="truncate font-display text-[1.1rem] font-semibold tracking-tight">{title}</div>
            <div className="truncate text-xs text-muted-foreground">
              {sub} · <span className="text-foreground/80">{periodTitle(period)}</span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <PeriodPicker value={period} onChange={setPeriod} presets={presets} />
          {exportRows && (
            <ExportButtons
              rows={exportRows.rows} track={exportRows.track} userMap={exportRows.userMap}
              title={title} period={period}
            />
          )}
        </div>
      </div>
      {stats && stats.length > 0 && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          {stats.map((s) => {
            const st = tileToneFromClass(s.tone || "muted");
            return (
              <div key={s.label} className={`tone-${st} stat-tile px-3.5 py-3`}>
                <div className="flex items-center gap-1.5">
                  <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-[color:var(--tile-tone)]" />
                  <div className="truncate text-caption font-medium text-muted-foreground">{s.label}</div>
                </div>
                <div className="mono mt-1.5 truncate text-lg font-semibold leading-none tabular-nums text-foreground">{s.value}</div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// ─── Export buttons (XLSX / PDF) ───────────────────────────────────────────
// Exports the transactions currently scoped to the selected period. Runs
// entirely client-side so the exact rows the admin sees are what land in
// the file — no server round trip, no drift.
export function ExportButtons({
  rows, track, userMap, title, period,
}: {
  rows: Tx[]; track: Track; userMap: Map<string, WalletUser>;
  title: string; period: PeriodKey;
}) {
  const periodLabel = periodTitle(period);
  const stamp = new Date().toISOString().slice(0, 10);
  const safeTitle = title.replace(/[^a-z0-9]+/gi, "-").toLowerCase().replace(/(^-|-$)/g, "");
  const filename = `${safeTitle || "wallet"}-${stamp}`;

  const sorted = rows.slice().sort((a, b) => b.ts.localeCompare(a.ts));
  const rowFor = (t: Tx) => {
    const u = userMap.get(t.telegram_id);
    return {
      when: formatDateTime(t.ts),
      user: u?.telegramName || t.telegram_id,
      telegramId: t.telegram_id,
      kind: t.kind || "",
      deltaText: (t.delta >= 0 ? "+" : "-") + fmt(track, t.delta),
      balance: fmt(track, t.balance_after),
      note: t.note || "",
      ref: t.ref || "",
      admin: t.admin_actor || "",
    };
  };
  const totalAdded = rows.filter(r => r.delta > 0).reduce((s, r) => s + r.delta, 0);
  const totalUsed  = rows.filter(r => r.delta < 0).reduce((s, r) => s + Math.abs(r.delta), 0);

  const escapeHtml = (value: string | number) => String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

  const doXlsx = async () => {
    try {
      const XLSX = await import("xlsx");
      const data = sorted.map(rowFor);
      const summary = [
        ["Section", title],
        ["Period", periodLabel],
        ["Generated", new Date().toLocaleString()],
        ["Rows", data.length],
        ["Total added", fmt(track, totalAdded)],
        ["Total used", fmt(track, totalUsed)],
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), "Summary");
      const ws = XLSX.utils.json_to_sheet(data, {
        header: ["when", "user", "telegramId", "kind", "deltaText", "balance", "note", "ref", "admin"],
      });
      XLSX.utils.book_append_sheet(wb, ws, "Transactions");
      XLSX.writeFile(wb, `${filename}.xlsx`);
      toast.success(`Exported ${data.length} rows to XLSX`, { important: true });
    } catch (e: any) {
      toast.error(`XLSX export failed: ${e?.message || e}`);
    }
  };

  const doPdf = async () => {
    try {
      const printable = window.open("", "_blank", "noopener,noreferrer");
      if (!printable) {
        toast.error("PDF export blocked by the browser. Allow pop-ups and try again.");
        return;
      }

      const tableRows = sorted.map(rowFor).map(r => `
        <tr>
          <td>${escapeHtml(r.when)}</td>
          <td>${escapeHtml(r.user)}</td>
          <td>${escapeHtml(r.telegramId)}</td>
          <td>${escapeHtml(r.kind)}</td>
          <td class="numeric">${escapeHtml(r.deltaText)}</td>
          <td class="numeric">${escapeHtml(r.balance)}</td>
          <td>${escapeHtml(r.note)}</td>
          <td>${escapeHtml(r.ref)}</td>
          <td>${escapeHtml(r.admin)}</td>
        </tr>
      `).join("");

      printable.document.write(`<!doctype html>
        <html>
          <head>
            <title>${escapeHtml(filename)}.pdf</title>
            <meta charset="utf-8" />
            <style>
              @page { size: A4 landscape; margin: 14mm; }
              body { font-family: Arial, sans-serif; color: #111827; }
              h1 { margin: 0 0 6px; font-size: 20px; }
              .meta { margin-bottom: 12px; color: #4b5563; font-size: 11px; }
              table { width: 100%; border-collapse: collapse; font-size: 9px; }
              th { background: #1f2937; color: #ffffff; text-align: left; }
              th, td { border: 1px solid #d1d5db; padding: 5px; vertical-align: top; word-break: break-word; }
              tr:nth-child(even) td { background: #f9fafb; }
              .numeric { text-align: right; white-space: nowrap; }
            </style>
          </head>
          <body>
            <h1>${escapeHtml(title)}</h1>
            <div class="meta">
              Period: ${escapeHtml(periodLabel)} · Generated: ${escapeHtml(new Date().toLocaleString())}<br />
              Rows: ${rows.length} · Added: ${escapeHtml(fmt(track, totalAdded))} · Used: ${escapeHtml(fmt(track, totalUsed))}
            </div>
            <table>
              <thead>
                <tr>
                  <th>When</th><th>User</th><th>TG ID</th><th>Kind</th><th>Delta</th><th>Balance</th><th>Note</th><th>Ref</th><th>Admin</th>
                </tr>
              </thead>
              <tbody>${tableRows}</tbody>
            </table>
            <script>window.addEventListener('load', () => setTimeout(() => window.print(), 100));</script>
          </body>
        </html>`);
      printable.document.close();
      toast.success(`Opened ${rows.length} rows for PDF export`, { important: true });
    } catch (e: any) {
      toast.error(`PDF export failed: ${e?.message || e}`);
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      <Button variant="outline" size="sm" onClick={doXlsx} disabled={rows.length === 0}
        title="Export current period to XLSX">
        <Download className="mr-1 h-3.5 w-3.5" /> XLSX
      </Button>
      <Button variant="outline" size="sm" onClick={doPdf} disabled={rows.length === 0}
        title="Export current period to PDF">
        <FileText className="mr-1 h-3.5 w-3.5" /> PDF
      </Button>
    </div>
  );
}

// ─── Sparkline chart (added vs used) ───────────────────────────────────────
// Buckets rows into `bucketMs(period)` slots inside the current period bounds
// and draws two smoothed area lines. Purely data-driven, no external chart lib.
export function TrendChart({
  title, subtitle, rows, period, format,
  addedLabel = "Added", usedLabel = "Used",
  accounts, accountsLabel = "Plans bought",
}: {
  title: string; subtitle?: string;
  rows: Tx[]; period: PeriodKey;
  format: (n: number) => string;
  addedLabel?: string; usedLabel?: string;
  accounts?: Account[];
  accountsLabel?: string;
}) {
  const [from, to] = periodBounds(period);
  const step = bucketMs(period);
  const start = period.kind === "preset" && period.preset === "all"
    ? (rows.length ? Math.min(...rows.map(r => new Date(r.ts).getTime())) : Date.now() - step * 20)
    : from;
  const end = period.kind === "preset" && period.preset === "all" ? Date.now() : to;
  const bucketCount = Math.max(6, Math.min(60, Math.ceil((end - start) / step)));
  const size = (end - start) / bucketCount;
  const added = new Array(bucketCount).fill(0);
  const used = new Array(bucketCount).fill(0);
  const bought = new Array(bucketCount).fill(0);
  for (const r of rows) {
    const t = new Date(r.ts).getTime();
    if (t < start || t >= end) continue;
    const i = Math.min(bucketCount - 1, Math.floor((t - start) / size));
    if (r.delta >= 0) added[i] += r.delta;
    else used[i] += Math.abs(r.delta);
  }
  if (accounts) {
    for (const a of accounts) {
      const t = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      if (!t || t < start || t >= end) continue;
      const i = Math.min(bucketCount - 1, Math.floor((t - start) / size));
      bought[i] += 1;
    }
  }
  const maxMoney = Math.max(1, ...added, ...used);
  const maxBought = Math.max(1, ...bought);
  const W = 800, H = 140, PAD = 8;
  const x = (i: number) => PAD + (i * (W - PAD * 2)) / Math.max(1, bucketCount - 1);
  const y = (v: number) => H - PAD - (v / maxMoney) * (H - PAD * 2);
  const yB = (v: number) => H - PAD - (v / maxBought) * (H - PAD * 2);
  const line = (arr: number[]) => arr.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = (arr: number[]) => `${line(arr)} L${x(arr.length - 1).toFixed(1)},${H - PAD} L${x(0).toFixed(1)},${H - PAD} Z`;
  const boughtLine = bought.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${yB(v).toFixed(1)}`).join(" ");
  const totAdded = added.reduce((s, v) => s + v, 0);
  const totUsed  = used.reduce((s, v) => s + v, 0);
  const totBought = bought.reduce((s, v) => s + v, 0);
  const startLabel = new Date(start).toLocaleString(undefined, { month: "short", day: "numeric" });
  const endLabel   = new Date(end).toLocaleString(undefined, { month: "short", day: "numeric" });
  return (
    <Card className="p-5">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="font-display text-sm font-semibold">{title}</div>
          {subtitle && <div className="text-xs text-muted-foreground">{subtitle}</div>}
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-success" />{addedLabel} <b className="mono tabular-nums text-success">{format(totAdded)}</b></span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-destructive" />{usedLabel} <b className="mono tabular-nums text-destructive">{format(totUsed)}</b></span>
          {accounts && (
            <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary" />{accountsLabel} <b className="mono tabular-nums text-primary">{totBought.toLocaleString()}</b></span>
          )}
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-[140px] w-full">
        <defs>
          <linearGradient id="wa-add" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--color-success)" stopOpacity="0.35" />
            <stop offset="100%" stopColor="var(--color-success)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="wa-use" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--color-destructive)" stopOpacity="0.3" />
            <stop offset="100%" stopColor="var(--color-destructive)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area(added)} fill="url(#wa-add)" />
        <path d={area(used)}  fill="url(#wa-use)" />
        <path d={line(added)} fill="none" stroke="var(--color-success)" strokeWidth="1.5" />
        <path d={line(used)}  fill="none" stroke="var(--color-destructive)" strokeWidth="1.5" />
        {accounts && (
          <path d={boughtLine} fill="none" stroke="var(--color-primary)" strokeWidth="1.5" strokeDasharray="4 3" />
        )}
      </svg>
      <div className="mono mt-1 flex justify-between text-xs text-muted-foreground">
        <span>{startLabel}</span><span>{endLabel}</span>
      </div>
    </Card>
  );
}

// ─── Ledger card wrapper ───────────────────────────────────────────────────
export function LedgerCard({
  title, subtitle, rows, track, userMap, findInvoice, onOpenInvoice,
}: {
  title: string; subtitle?: string;
  rows: Tx[]; track: Track;
  userMap: Map<string, WalletUser>;
  findInvoice: (ref: string) => Invoice | undefined;
  onOpenInvoice: (i: Invoice) => void;
}) {
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">{title}</div>
          {subtitle && <div className="text-xs text-muted-foreground">{subtitle}</div>}
        </div>
        <span className="mono text-xs text-muted-foreground">{rows.length} rows</span>
      </div>
      <div className="max-h-[520px] overflow-auto">
        <LedgerTable rows={rows.slice().sort((a, b) => b.ts.localeCompare(a.ts))} track={track}
          userMap={userMap} findInvoice={findInvoice} onOpenInvoice={onOpenInvoice} />
      </div>
    </Card>
  );
}

// ─── PlanExpiryCard ────────────────────────────────────────────────────────
// Shared expiry log used by every wallet section. Filters a list of accounts
// (already scoped to a funding source by the caller) into three buckets:
// Active, Expiring in window, Expired in window. Each tab shows the user,
// plan, dates and status so admins can act on renewals.
export function PlanExpiryCard({
  title, subtitle, accounts, period, userMap, monthOnly = false,
  id, tab: tabProp, onTabChange,
}: {
  title: string;
  subtitle: string;
  accounts: Account[];
  period: PeriodKey;
  userMap: Map<string, WalletUser>;
  monthOnly?: boolean;
  id?: string;
  tab?: "active" | "expiring" | "expired";
  onTabChange?: (t: "active" | "expiring" | "expired") => void;
}) {
  const [tabState, setTabState] = useState<"active" | "expiring" | "expired">("expiring");
  const tab = tabProp ?? tabState;
  const setTab = (t: "active" | "expiring" | "expired") => {
    if (onTabChange) onTabChange(t); else setTabState(t);
  };
  const [winStart, winEnd] = periodBounds(period);
  const nowMs = Date.now();
  const isMonthPreset = period.kind === "preset" && period.preset === "month";
  const showExpiryTabs = !monthOnly || isMonthPreset;

  const active = accounts.filter(a => a.status === "active" || a.status === "trial");
  const inWin = accounts.filter(a => {
    const ms = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
    return ms >= winStart && ms <= winEnd;
  });
  const expiring = inWin.filter(a => new Date(a.expiresAt).getTime() > nowMs);
  const expired = inWin.filter(a => new Date(a.expiresAt).getTime() <= nowMs);

  const rows = tab === "active" ? active : tab === "expiring" ? expiring : expired;

  return (
    <Card id={id} className="overflow-hidden scroll-mt-24">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">{title}</div>
          <div className="text-xs text-muted-foreground">{subtitle}</div>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-border/60 bg-background/60 p-0.5">
          <button onClick={() => setTab("active")}
            className={`rounded px-2 py-1 text-xs ${tab === "active" ? "bg-success/15 text-success" : "text-muted-foreground hover:text-foreground"}`}>
            Active <span className="mono opacity-70">{active.length}</span>
          </button>
          {showExpiryTabs && (
            <>
              <button onClick={() => setTab("expiring")}
                className={`rounded px-2 py-1 text-xs ${tab === "expiring" ? "bg-warning/15 text-warning" : "text-muted-foreground hover:text-foreground"}`}>
                Expiring <span className="mono opacity-70">{expiring.length}</span>
              </button>
              <button onClick={() => setTab("expired")}
                className={`rounded px-2 py-1 text-xs ${tab === "expired" ? "bg-destructive/15 text-destructive" : "text-muted-foreground hover:text-foreground"}`}>
                Expired <span className="mono opacity-70">{expired.length}</span>
              </button>
            </>
          )}
        </div>
      </div>
      <div className="max-h-[380px] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState inset icon={Inbox} title="Nothing in this window" description="Widen the date range to see earlier activity." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card">
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Protocol</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(a => {
                const bu = a.telegramId ? userMap.get(a.telegramId) : undefined;
                const expMs = a.expiresAt ? new Date(a.expiresAt).getTime() : 0;
                const isDead = expMs <= nowMs;
                return (
                  <TableRow key={a.id}>
                    <TableCell>
                      {a.telegramId ? (
                        <a href={userProfileLink(a.telegramId)} className="text-xs text-primary hover:underline">
                          {bu?.telegramName || a.telegramId}
                        </a>
                      ) : <span className="text-xs text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className="text-xs">{a.planId || a.username}</TableCell>
                    <TableCell><ProtocolBadge protocol={a.protocol} size="xs" /></TableCell>
                    <TableCell className="mono text-xs">{a.createdAt ? formatDateTime(a.createdAt) : "—"}</TableCell>
                    <TableCell className="mono text-xs">{a.expiresAt ? formatDateTime(a.expiresAt) : "—"}</TableCell>
                    <TableCell>
                      <Badge variant="outline"
                        className={`text-xs ${isDead ? "border-destructive/40 text-destructive" : tab === "expiring" ? "border-warning/40 text-warning" : "border-success/40 text-success"}`}>
                        {isDead ? "expired" : a.status}
                      </Badge>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>
    </Card>
  );
}

// ─── Per-plan earnings roll-up ─────────────────────────────────────────────
// Groups a list of prepaid txs by plan and shows what each plan is actually
// worth: qty sold, list price (gross), what was paid, discount applied and
// net earned. Used by both the real-money Prepaid and the gifted Prepaid
// sections so admins can answer "how much did we earn from each plan, and
// how much did we give away in discounts/gifts".

export function computeListPrices(invoices: Invoice[]): Map<string, number> {
  // Best-effort list price per plan = the max invoice amount ever recorded
  // for that plan across every payment method. Real-money sales anchor the
  // list price; gifted / redeem-code invoices (often 0) don't drag it down.
  const m = new Map<string, number>();
  for (const inv of invoices) {
    if (!inv.planName) continue;
    const cur = m.get(inv.planName) ?? 0;
    if (inv.amountCents > cur) m.set(inv.planName, inv.amountCents);
  }
  return m;
}

export function PerPlanEarningsCard({
  title, subtitle, rows, invoices, findInvoice, giftMode = false,
}: {
  title: string;
  subtitle?: string;
  rows: Tx[];
  invoices: Invoice[];
  findInvoice: (ref: string) => Invoice | undefined;
  /** When true, missing invoices are treated as fully gifted (paid = 0). */
  giftMode?: boolean;
}) {
  const listPrices = useMemo(() => computeListPrices(invoices), [invoices]);
  type Row = {
    plan: string; qty: number; txns: number;
    users: Set<string>;
    list: number;   // per-unit list price
    gross: number;  // list × qty
    paid: number;   // sum of invoice amounts (or 0 in gift mode)
  };
  const groups = new Map<string, Row>();
  for (const t of rows) {
    const ref = extractInvoiceRef(t);
    const inv = ref ? findInvoice(ref) : undefined;
    const plan = inv?.planName || t.note || t.ref || "—";
    const qty = Math.abs(t.delta) || 1;
    const list = listPrices.get(plan) ?? inv?.amountCents ?? 0;
    const paid = giftMode ? (inv?.amountCents ?? 0) : (inv?.amountCents ?? list * qty);
    const g = groups.get(plan) ?? { plan, qty: 0, txns: 0, users: new Set<string>(), list, gross: 0, paid: 0 };
    g.qty += qty; g.txns += 1;
    g.users.add(t.telegram_id);
    g.list = Math.max(g.list, list);
    g.gross += list * qty;
    g.paid  += paid;
    groups.set(plan, g);
  }
  const list = [...groups.values()]
    .map(r => ({ ...r, discount: Math.max(0, r.gross - r.paid), pct: r.gross ? Math.round(((r.gross - r.paid) / r.gross) * 100) : 0 }))
    .sort((a, b) => b.paid - a.paid || b.gross - a.gross);
  const totQty   = list.reduce((s, r) => s + r.qty, 0);
  const totGross = list.reduce((s, r) => s + r.gross, 0);
  const totPaid  = list.reduce((s, r) => s + r.paid, 0);
  const totDisc  = Math.max(0, totGross - totPaid);
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
        <div>
          <div className="font-display text-sm font-semibold">{title}</div>
          {subtitle && <div className="text-xs text-muted-foreground">{subtitle}</div>}
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Badge variant="outline">{list.length} plan{list.length === 1 ? "" : "s"}</Badge>
          <Badge variant="outline" className="text-primary">{totQty}× sold</Badge>
          <Badge variant="outline" className="text-success">{formatMoney(totPaid)} earned</Badge>
          {totDisc > 0 && (
            <Badge variant="outline" className="text-warning">−{formatMoney(totDisc)} discount</Badge>
          )}
        </div>
      </div>
      <div className="max-h-[420px] overflow-auto">
        {list.length === 0 ? (
          <EmptyState inset icon={Package} title="No plan activity" description="No plan was created, renewed or cancelled in this scope." />
        ) : (
          <Table>
            <TableHeader className="sticky top-0 bg-card">
              <TableRow>
                <TableHead>Plan</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Users</TableHead>
                <TableHead className="text-right">List / unit</TableHead>
                <TableHead className="text-right">Gross (@ list)</TableHead>
                <TableHead className="text-right">Discount</TableHead>
                <TableHead className="text-right">Net earned</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map(r => (
                <TableRow key={r.plan}>
                  <TableCell className="text-xs">{r.plan}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs">{r.qty}×</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs">{r.users.size}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs">{r.list ? formatMoney(r.list) : "—"}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs text-muted-foreground">{r.gross ? formatMoney(r.gross) : "—"}</TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs text-warning">
                    {r.discount > 0 ? `−${formatMoney(r.discount)}${r.pct ? ` · ${r.pct}%` : ""}` : "—"}
                  </TableCell>
                  <TableCell className="mono text-right tabular-nums text-xs text-success">
                    {formatMoney(r.paid)}
                  </TableCell>
                </TableRow>
              ))}
              <TableRow className="bg-muted/20 font-medium">
                <TableCell className="text-xs">Total</TableCell>
                <TableCell className="mono text-right tabular-nums text-xs">{totQty}×</TableCell>
                <TableCell />
                <TableCell />
                <TableCell className="mono text-right tabular-nums text-xs text-muted-foreground">{totGross ? formatMoney(totGross) : "—"}</TableCell>
                <TableCell className="mono text-right tabular-nums text-xs text-warning">
                  {totDisc > 0 ? `−${formatMoney(totDisc)}` : "—"}
                </TableCell>
                <TableCell className="mono text-right tabular-nums text-xs text-success">{formatMoney(totPaid)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        )}
      </div>
    </Card>
  );
}
