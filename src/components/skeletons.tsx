import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * Per-page skeletons. Each mirrors the real page's layout rhythm so
 * the shell doesn't jump when data arrives. Kept intentionally cheap:
 * pure primitives, no state, no effects, no data fetching. One tiny
 * chunk lazy-loaded via each route's `pendingComponent`.
 */

const Wrap = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <div className={cn("space-y-5 animate-in fade-in-0 duration-75 fill-mode-both", className)} style={{ animationDelay: '0ms' }}>{children}</div>
);

const Head = ({ actions = 2 }: { actions?: number }) => (
  <div className="flex flex-wrap items-end justify-between gap-3">
    <div className="space-y-2">
      <Skeleton className="h-6 w-56" />
      <Skeleton className="h-3.5 w-80" />
    </div>
    <div className="flex items-center gap-2">
      {Array.from({ length: actions }).map((_, i) => (
        <Skeleton key={i} className="h-9 w-24 rounded-lg" />
      ))}
    </div>
  </div>
);

const StatCards = ({ n = 4 }: { n?: number }) => (
  <div className={cn("grid gap-3", n <= 2 ? "sm:grid-cols-2" : n === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2 xl:grid-cols-4")}>
    {Array.from({ length: n }).map((_, i) => (
      <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
        <Skeleton className="h-2.5 w-20" />
        <Skeleton className="mt-3 h-6 w-24" />
        <Skeleton className="mt-2 h-3 w-14" />
      </Card>
    ))}
  </div>
);

const TableCard = ({ rows = 8, cols = 4 }: { rows?: number; cols?: number }) => (
  <Card className="overflow-hidden border-border/60 bg-card/70 backdrop-blur">
    <div className="flex items-center gap-3 border-b border-border/60 px-4 py-3">
      <Skeleton className="h-4 w-4 rounded" />
      <Skeleton className="h-3.5 w-40" />
      <Skeleton className="ml-auto h-3 w-20" />
    </div>
    <div className="divide-y divide-border/60">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 px-4 py-3.5">
          <Skeleton className="h-9 w-9 rounded-lg" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          {Array.from({ length: cols - 1 }).map((_, j) => (
            <Skeleton key={j} className="hidden h-3.5 w-20 md:block" />
          ))}
          <Skeleton className="h-8 w-16 rounded-md" />
        </div>
      ))}
    </div>
  </Card>
);

const FormCard = ({ fields = 6 }: { fields?: number }) => (
  <Card className="border-border/60 bg-card/70 p-6 backdrop-blur">
    <div className="grid gap-4 md:grid-cols-2">
      {Array.from({ length: fields }).map((_, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-10 w-full rounded-md" />
        </div>
      ))}
    </div>
    <div className="mt-6 flex justify-end gap-2">
      <Skeleton className="h-9 w-24 rounded-md" />
      <Skeleton className="h-9 w-28 rounded-md" />
    </div>
  </Card>
);

const Tabs = ({ n = 3 }: { n?: number }) => (
  <div className="flex gap-1 border-b border-border/60 pb-2">
    {Array.from({ length: n }).map((_, i) => (
      <Skeleton key={i} className="h-8 w-24 rounded-md" />
    ))}
  </div>
);

const Chart = ({ h = 220 }: { h?: number }) => (
  <Card className="border-border/60 bg-card/70 p-5 backdrop-blur">
    <Skeleton className="h-3.5 w-40" />
    <Skeleton className="mt-4 w-full rounded-md" style={{ height: h }} />
  </Card>
);

/* ------------------------------ pages ------------------------------ */

export function DashboardSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <StatCards n={4} />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2"><Chart h={260} /></div>
        <Chart h={260} />
      </div>
      <TableCard rows={6} cols={4} />
    </Wrap>
  );
}

export function AccountsSkeleton() {
  return (
    <Wrap>
      <Head actions={3} />
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-8 w-24 rounded-full" />
        ))}
      </div>
      <TableCard rows={10} cols={5} />
    </Wrap>
  );
}

export function AccountDetailSkeleton() {
  return (
    <Wrap>
      <div className="flex items-center gap-3">
        <Skeleton className="h-9 w-9 rounded-lg" />
        <div className="space-y-2">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-3 w-64" />
        </div>
        <div className="ml-auto flex gap-2">
          <Skeleton className="h-9 w-24 rounded-md" />
          <Skeleton className="h-9 w-24 rounded-md" />
        </div>
      </div>
      <StatCards n={4} />
      <Tabs n={4} />
      <div className="grid gap-4 md:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="mt-3 h-24 w-full rounded-md" />
            <div className="mt-3 flex gap-2">
              <Skeleton className="h-7 w-20 rounded-md" />
              <Skeleton className="h-7 w-20 rounded-md" />
            </div>
          </Card>
        ))}
      </div>
    </Wrap>
  );
}

export function AlertsSkeleton() {
  return (
    <Wrap>
      <Card className="flex items-center gap-3 border-border/60 bg-card/70 p-5 backdrop-blur">
        <Skeleton className="h-5 w-5 rounded" />
        <div className="space-y-2"><Skeleton className="h-3.5 w-72" /><Skeleton className="h-3 w-96 max-w-full" /></div>
      </Card>
      {Array.from({ length: 5 }).map((_, i) => (
        <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
          <div className="flex items-start gap-3">
            <Skeleton className="h-4 w-4" />
            <div className="flex-1 space-y-2">
              <div className="flex gap-2"><Skeleton className="h-5 w-16" /><Skeleton className="h-5 w-20" /><Skeleton className="h-3 w-32" /></div>
              <Skeleton className="h-3.5 w-2/3" />
            </div>
            <Skeleton className="h-8 w-24 rounded-md" />
          </div>
        </Card>
      ))}
    </Wrap>
  );
}

export function BackupsSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <StatCards n={3} />
      <FormCard fields={4} />
      <TableCard rows={6} cols={3} />
    </Wrap>
  );
}

export function BlocklistSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <div className="flex gap-2"><Skeleton className="h-10 flex-1 rounded-md" /><Skeleton className="h-10 w-28 rounded-md" /></div>
      <TableCard rows={10} cols={3} />
    </Wrap>
  );
}

export function BotSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <Tabs n={5} />
      <FormCard fields={8} />
    </Wrap>
  );
}

export function CdnsSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
            <div className="flex items-center gap-3">
              <Skeleton className="h-10 w-10 rounded-lg" />
              <div className="flex-1 space-y-2"><Skeleton className="h-4 w-32" /><Skeleton className="h-3 w-48" /></div>
              <Skeleton className="h-6 w-14 rounded-full" />
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2">
              {Array.from({ length: 3 }).map((_, j) => <Skeleton key={j} className="h-8 rounded-md" />)}
            </div>
          </Card>
        ))}
      </div>
    </Wrap>
  );
}

export function ConnectionsSkeleton() {
  return (
    <Wrap>
      <Head actions={1} />
      <StatCards n={4} />
      <TableCard rows={12} cols={5} />
    </Wrap>
  );
}

export function GiftsSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <div className="grid gap-4 lg:grid-cols-2">
        <FormCard fields={4} />
        <FormCard fields={4} />
      </div>
      <TableCard rows={8} cols={4} />
    </Wrap>
  );
}

export function HostsSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <Card className="overflow-hidden border-border/60 bg-card/70 backdrop-blur">
        <div className="grid grid-cols-[160px_repeat(3,1fr)] gap-2 border-b border-border/60 p-3">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-4" />)}
        </div>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="grid grid-cols-[160px_repeat(3,1fr)] gap-2 border-b border-border/60 p-3">
            <Skeleton className="h-8" />
            <Skeleton className="h-8" /><Skeleton className="h-8" /><Skeleton className="h-8" />
          </div>
        ))}
      </Card>
    </Wrap>
  );
}

export function InvoicesSkeleton() {
  return (
    <Wrap>
      <Head actions={3} />
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9 w-32 rounded-md" />)}
      </div>
      <StatCards n={3} />
      <TableCard rows={10} cols={5} />
    </Wrap>
  );
}

export function LogsSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <Tabs n={4} />
      <Card className="border-border/60 bg-card/70 p-3 backdrop-blur">
        <div className="space-y-1.5 font-mono">
          {Array.from({ length: 24 }).map((_, i) => (
            <Skeleton key={i} className="h-3" style={{ width: `${40 + ((i * 37) % 55)}%` }} />
          ))}
        </div>
      </Card>
    </Wrap>
  );
}

export function PaymentsSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <StatCards n={3} />
      <FormCard fields={4} />
      <TableCard rows={8} cols={4} />
    </Wrap>
  );
}

export function PlansSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <Card key={i} className="border-border/60 bg-card/70 p-5 backdrop-blur">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="mt-2 h-3 w-48" />
            <Skeleton className="mt-4 h-8 w-24" />
            <div className="mt-4 space-y-2">
              {Array.from({ length: 4 }).map((_, j) => <Skeleton key={j} className="h-3 w-full" />)}
            </div>
            <Skeleton className="mt-5 h-9 w-full rounded-md" />
          </Card>
        ))}
      </div>
    </Wrap>
  );
}

export function ReferralsSkeleton() {
  return (
    <Wrap>
      <Head actions={1} />
      <StatCards n={4} />
      <div className="grid gap-4 lg:grid-cols-2">
        <FormCard fields={4} />
        <TableCard rows={6} cols={3} />
      </div>
    </Wrap>
  );
}

export function RoutingSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <Tabs n={3} />
      {Array.from({ length: 5 }).map((_, i) => (
        <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
          <div className="flex items-center gap-3">
            <Skeleton className="h-4 w-4" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="ml-auto h-8 w-20 rounded-md" />
          </div>
          <Skeleton className="mt-3 h-3 w-2/3" />
        </Card>
      ))}
    </Wrap>
  );
}

export function SettingsSkeleton() {
  return (
    <Wrap>
      <Head actions={1} />
      <Tabs n={5} />
      <div className="grid gap-4 lg:grid-cols-2">
        <FormCard fields={6} />
        <FormCard fields={6} />
      </div>
    </Wrap>
  );
}

export function SupportSkeleton() {
  return (
    <Wrap>
      <Head actions={1} />
      <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
        <Card className="border-border/60 bg-card/70 p-3 backdrop-blur">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="flex items-center gap-2 border-b border-border/60 py-3 last:border-0">
              <Skeleton className="h-9 w-9 rounded-full" />
              <div className="flex-1 space-y-1.5"><Skeleton className="h-3.5 w-24" /><Skeleton className="h-3 w-32" /></div>
            </div>
          ))}
        </Card>
        <Card className="flex min-h-[520px] flex-col border-border/60 bg-card/70 p-4 backdrop-blur">
          <div className="flex-1 space-y-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className={cn("flex", i % 2 ? "justify-end" : "")}>
                <Skeleton className="h-14 w-2/3 rounded-2xl" />
              </div>
            ))}
          </div>
          <Skeleton className="mt-3 h-11 w-full rounded-md" />
        </Card>
      </div>
    </Wrap>
  );
}

export function TunnelsSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <StatCards n={3} />
      <TableCard rows={8} cols={4} />
    </Wrap>
  );
}

export function UsersSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <Tabs n={2} />
      <StatCards n={4} />
      <TableCard rows={10} cols={5} />
    </Wrap>
  );
}

export function WalletTracksSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <TableCard rows={12} cols={5} />
    </Wrap>
  );
}

export function WalletSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => (
          <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
            <Skeleton className="h-2.5 w-20" />
            <Skeleton className="mt-3 h-6 w-24" />
            <Skeleton className="mt-2 h-3 w-16" />
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <FormCard fields={4} />
        <FormCard fields={4} />
      </div>
      <TableCard rows={8} cols={4} />
    </Wrap>
  );
}

export function XraySkeleton() {
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Card className="border-border/60 bg-card/70 p-6 backdrop-blur">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <Skeleton className="h-6 w-6" />
            <div className="space-y-2"><Skeleton className="h-4 w-32" /><Skeleton className="h-3 w-64" /></div>
          </div>
          <div className="flex gap-2"><Skeleton className="h-6 w-16" /><Skeleton className="h-6 w-20" /></div>
        </div>
        <div className="mt-6 grid gap-3 sm:grid-cols-[1fr_auto_auto]">
          <Skeleton className="h-10 rounded-md" />
          <Skeleton className="h-10 w-40 rounded-md" />
          <Skeleton className="h-10 w-24 rounded-md" />
        </div>
      </Card>
      <Tabs n={3} />
      <Card className="border-border/60 bg-card/70 p-3 backdrop-blur">
        <div className="space-y-1.5 font-mono">
          {Array.from({ length: 20 }).map((_, i) => (
            <Skeleton key={i} className="h-3" style={{ width: `${45 + ((i * 29) % 50)}%` }} />
          ))}
        </div>
      </Card>
    </div>
  );
}

export function NodesSkeleton() {
  return (
    <Wrap>
      <Head actions={3} />
      {/* Fleet status summary — online / offline / pending / installing / degraded */}
      <StatCards n={4} />
      <div className="flex flex-wrap gap-2">
        <Skeleton className="h-9 flex-1 min-w-[220px] rounded-md" />
        <Skeleton className="h-9 w-28 rounded-md" />
        <Skeleton className="h-9 w-28 rounded-md" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
            <div className="flex items-start gap-3">
              <Skeleton className="h-10 w-10 rounded-lg" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex items-center gap-2">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-5 w-14 rounded-full" />
                </div>
                <Skeleton className="h-3 w-40" />
              </div>
              <Skeleton className="h-8 w-8 rounded-md" />
            </div>
            <div className="mt-4 grid grid-cols-4 gap-2">
              {Array.from({ length: 4 }).map((_, j) => (
                <div key={j} className="rounded-lg border border-border/60 bg-background/40 px-2 py-2 space-y-1.5">
                  <Skeleton className="h-2.5 w-12" />
                  <Skeleton className="h-3.5 w-14" />
                </div>
              ))}
            </div>
            <div className="mt-4 flex items-center gap-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="ml-auto h-8 w-20 rounded-md" />
              <Skeleton className="h-8 w-8 rounded-md" />
            </div>
          </Card>
        ))}
      </div>
    </Wrap>
  );
}

export function NodeDetailSkeleton() {
  return (
    <Wrap>
      <div className="flex flex-wrap items-center gap-3">
        <Skeleton className="h-9 w-24 rounded-md" />
        <Skeleton className="h-9 w-9 rounded-lg" />
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
          <Skeleton className="h-3 w-64" />
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Skeleton className="h-9 w-24 rounded-md" />
          <Skeleton className="h-9 w-24 rounded-md" />
          <Skeleton className="h-9 w-9 rounded-md" />
        </div>
      </div>

      {/* Section pills (overview / traffic / ops / setup) */}
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-7 w-20 rounded-full" />
        ))}
      </div>

      {/* Sessions · CPU · RAM · Disk · Traffic · NIC speed · NIC traffic */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => (
          <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
            <div className="flex items-center gap-2">
              <Skeleton className="h-3.5 w-3.5 rounded" />
              <Skeleton className="h-2.5 w-20" />
            </div>
            <Skeleton className="mt-3 h-7 w-28" />
            <Skeleton className="mt-2 h-3 w-24" />
            <Skeleton className="mt-3 h-1.5 w-full rounded-full" />
          </Card>
        ))}
      </div>

      {/* NIC inventory + protocol usage */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Chart h={180} />
        <Chart h={180} />
      </div>

      {/* Connected sessions */}
      <TableCard rows={6} cols={5} />

      {/* Usage-by-period card grid (last hour / today / yesterday / 7d / 30d / 12mo) */}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-2 h-6 w-28" />
            <Skeleton className="mt-3 h-3 w-full" />
            <Skeleton className="mt-2 h-3 w-2/3" />
          </Card>
        ))}
      </div>
    </Wrap>
  );
}

export function MinimalSkeleton() {
  return (
    <Wrap>
      <Head actions={2} />
      <StatCards n={3} />
    </Wrap>
  );
}


/* ------------------------- generic content-shaped variants ------------------------- */
// Reusable across any page that needs a shape-matched loading state without a
// bespoke `*Skeleton` component of its own.

export function ListSkeleton({ rows = 8, className }: { rows?: number; className?: string }) {
  return (
    <Card className={cn("overflow-hidden border-border/60 bg-card/70 backdrop-blur", className)}>
      <div className="divide-y divide-border/60">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 px-4 py-3">
            <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
            <Skeleton className="hidden h-3 w-16 shrink-0 sm:block" />
          </div>
        ))}
      </div>
    </Card>
  );
}

export function TableSkeleton({ rows = 8, cols = 5, className }: { rows?: number; cols?: number; className?: string }) {
  return (
    <Card className={cn("overflow-hidden border-border/60 bg-card/70 backdrop-blur", className)}>
      <div className="flex items-center gap-3 border-b border-border/60 px-4 py-3">
        {Array.from({ length: cols }).map((_, i) => (
          <Skeleton key={i} className={cn("h-3", i === 0 ? "w-32" : "hidden w-16 md:block")} />
        ))}
      </div>
      <div className="divide-y divide-border/60">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-3.5">
            {Array.from({ length: cols }).map((_, j) => (
              <Skeleton
                key={j}
                className={cn("h-3.5", j === 0 ? "w-1/4 min-w-[80px]" : "hidden w-20 md:block")}
              />
            ))}
          </div>
        ))}
      </div>
    </Card>
  );
}

export function CardGridSkeleton({ n = 6, className }: { n?: number; className?: string }) {
  return (
    <div className={cn("grid gap-4 md:grid-cols-2 xl:grid-cols-3", className)}>
      {Array.from({ length: n }).map((_, i) => (
        <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
          <div className="flex items-center gap-3">
            <Skeleton className="h-10 w-10 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
          <Skeleton className="mt-4 h-16 w-full rounded-md" />
          <div className="mt-3 flex gap-2">
            <Skeleton className="h-7 w-16 rounded-md" />
            <Skeleton className="h-7 w-16 rounded-md" />
          </div>
        </Card>
      ))}
    </div>
  );
}

export function DetailSkeleton({ className }: { className?: string }) {
  return (
    <Wrap className={className}>
      <div className="flex flex-wrap items-center gap-3">
        <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
        <div className="min-w-0 space-y-2">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-3 w-64" />
        </div>
        <div className="ml-auto flex shrink-0 gap-2">
          <Skeleton className="h-9 w-24 rounded-md" />
          <Skeleton className="h-9 w-9 rounded-md" />
        </div>
      </div>
      <StatCards n={4} />
      <div className="grid gap-4 md:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i} className="border-border/60 bg-card/70 p-4 backdrop-blur">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="mt-3 h-20 w-full rounded-md" />
          </Card>
        ))}
      </div>
    </Wrap>
  );
}

export function MapSkeleton({ h = 360, className }: { h?: number; className?: string }) {
  return (
    <Card className={cn("relative overflow-hidden border-border/60 bg-card/70 p-4 backdrop-blur", className)}>
      <Skeleton className="h-3.5 w-40" />
      <div className="relative mt-3 w-full overflow-hidden rounded-lg" style={{ height: h }}>
        <Skeleton className="absolute inset-0 h-full w-full rounded-lg" />
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton
            key={i}
            className="absolute h-2.5 w-2.5 rounded-full"
            style={{ left: `${8 + ((i * 47) % 84)}%`, top: `${12 + ((i * 31) % 70)}%` }}
          />
        ))}
      </div>
    </Card>
  );
}

export function ChartSkeleton({ h = 220, className }: { h?: number; className?: string }) {
  return <Chart h={h} />;
}
