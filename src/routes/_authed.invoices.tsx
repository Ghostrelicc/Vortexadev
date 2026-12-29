import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, Send, FileText, FileSpreadsheet, FileDown, Search } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ResponsiveTable, MobileRow } from "@/components/responsive-table";
import { EmptyState } from "@/components/patterns/empty-state";
import { api, formatMoney } from "@/lib/api";
import { toast } from "@/lib/toast";
import { PageBody, PageHeader, SectionRule } from "@/components/patterns/page";

export const Route = createFileRoute("/_authed/invoices")({
  head: () => ({ meta: [
{ title: "Invoices — ReignovaX VPN" },
{ name: "description", content: "Review ReignovaX VPN customer invoices." },
{ property: "og:title", content: "Invoices — ReignovaX VPN" },
{ property: "og:description", content: "Review ReignovaX VPN customer invoices." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: InvoicesPage,
});

type Period = "month" | "year" | "all";

function periodRange(p: Period): { start?: string; end?: string; label: string } {
  const now = new Date();
  if (p === "month") {
    const s = new Date(now.getFullYear(), now.getMonth(), 1);
    const e = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return { start: s.toISOString(), end: e.toISOString(), label: s.toLocaleString(undefined, { month: "long", year: "numeric" }) };
  }
  if (p === "year") {
    const s = new Date(now.getFullYear(), 0, 1);
    const e = new Date(now.getFullYear() + 1, 0, 1);
    return { start: s.toISOString(), end: e.toISOString(), label: `${now.getFullYear()}` };
  }
  return { label: "All time" };
}

function InvoicesPage() {
  const { data } = useQuery({ queryKey: ["invoices"], queryFn: () => api.invoices.list() });
  const [period, setPeriod] = useState<Period>("month");
  const [q, setQ] = useState("");
  const send = useMutation({
    mutationFn: (id: string) => api.invoices.send(id, "telegram"),
    onSuccess: () => toast.success("Invoice PDF sent via Telegram", { important: true }),
    onError: (e: Error) => toast.error(e.message),
  });

  const range = periodRange(period);
  const rows = useMemo(() => {
    const list = data ?? [];
    return list.filter((inv) => {
      if (range.start && inv.issuedAt < range.start) return false;
      if (range.end && inv.issuedAt >= range.end) return false;
      if (q) {
        const s = q.toLowerCase();
        if (!(`${inv.number} ${inv.username} ${inv.telegramId ?? ""} ${inv.planName}`.toLowerCase().includes(s))) return false;
      }
      return true;
    });
  }, [data, range.start, range.end, q]);

  const total = rows.reduce((s, r) => s + r.amountCents, 0);

  return (
    <PageBody>
      <PageHeader title="Invoices" actions={<>
          <Button variant="outline" size="sm" className="h-8" asChild>
            <a href={api.invoices.exportUrl("xlsx", { start: range.start, end: range.end })}>
              <FileSpreadsheet className="mr-1 h-3.5 w-3.5" /> Excel
            </a>
          </Button>
          <Button variant="outline" size="sm" className="h-8" asChild>
            <a href={api.invoices.exportUrl("pdf", { start: range.start, end: range.end })}>
              <FileDown className="mr-1 h-3.5 w-3.5" /> PDF
            </a>
          </Button>
      </>} />

      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={period} onValueChange={(v) => setPeriod(v as Period)}>
          <TabsList>
            <TabsTrigger value="month">This month</TabsTrigger>
            <TabsTrigger value="year">This year</TabsTrigger>
            <TabsTrigger value="all">All time</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search user, plan or number"
            aria-label="Search invoices" className="h-8 pl-8 text-xs" />
        </div>
      </div>

      <SectionRule label={range.label} hint={`${rows.length} invoices · ${formatMoney(total)}`} />
      <Card className="overflow-hidden border-border/60 bg-card/70 backdrop-blur">
        {rows.length === 0 ? <EmptyState inset icon={FileText} title="No invoices in this period" /> : <ResponsiveTable
          empty={<EmptyState inset icon={FileText} title="No invoices in this period" />}
          mobileCards={rows.map((inv) => (
            <MobileRow
              key={inv.id}
              title={
                <span className="flex items-center gap-1.5">
                  <span>{inv.number}</span>
                  <Badge variant="outline" className="mono text-xs">{inv.method}</Badge>
                </span>
              }
              subtitle={
                <>
                  {inv.username}
                  {inv.telegramId ? <span className="ml-1 text-muted-foreground">· {inv.telegramId}</span> : null}
                  <span className="text-muted-foreground"> · {inv.planName}</span>
                </>
              }
              right={formatMoney(inv.amountCents)}
              meta={new Date(inv.issuedAt).toLocaleDateString()}
              footer={
                <div className="flex justify-end gap-1">
                  <Button variant="ghost" size="sm" asChild title="Download PDF" className="h-7 gap-1 text-xs">
                    <a href={api.invoices.pdfUrl(inv.id)} target="_blank" rel="noreferrer"><Download className="h-3.5 w-3.5" /> PDF</a>
                  </Button>
                  <Button variant="ghost" size="sm" title="Send via Telegram" className="h-7 gap-1 text-xs"
                    disabled={!inv.telegramId || send.isPending}
                    onClick={() => send.mutate(inv.id)}><Send className="h-3.5 w-3.5" /> Send</Button>
                </div>
              }
            />
          ))}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Number</TableHead>
                <TableHead>Issued</TableHead>
                <TableHead>User</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Method</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((inv) => (
                <TableRow key={inv.id}>
                  <TableCell className="mono">{inv.number}</TableCell>
                  <TableCell className="mono text-xs">{new Date(inv.issuedAt).toLocaleDateString()}</TableCell>
                  <TableCell>{inv.username} <span className="mono ml-1 text-xs text-muted-foreground">{inv.telegramId ?? ""}</span></TableCell>
                  <TableCell>
                    {inv.planId ? (
                      <Link
                        to="/plans"
                        search={{ open: inv.planId }}
                        className="underline decoration-dotted hover:text-primary"
                      >
                        {inv.planName}
                      </Link>
                    ) : inv.planName}
                  </TableCell>

                  <TableCell><Badge variant="outline" className="mono text-xs">{inv.method}</Badge></TableCell>
                  <TableCell className="mono text-right tabular-nums">{formatMoney(inv.amountCents)}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="icon" asChild title="Download PDF">
                      <a href={api.invoices.pdfUrl(inv.id)} target="_blank" rel="noreferrer"><Download className="h-4 w-4" /></a>
                    </Button>
                    <Button variant="ghost" size="icon" title="Send PDF to user via Telegram"
                      disabled={!inv.telegramId || send.isPending}
                      onClick={() => send.mutate(inv.id)}><Send className="h-4 w-4" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </ResponsiveTable>}
      </Card>
    </PageBody>
  );
}
