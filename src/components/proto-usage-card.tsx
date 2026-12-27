import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import type { ProtoUsage } from "@/lib/node-user-usage-store";

function fmt(n: number) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let v = Math.max(0, n), i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 2)} ${u[i]}`;
}

const ROWS: { key: keyof ProtoUsage; label: string; tone: string; pill: string }[] = [
  { key: "xray",  label: "Xray", tone: "text-primary", pill: "bg-primary/10" },
  { key: "ssh",   label: "SSH", tone: "text-success-foreground", pill: "bg-success/10" },
];

export function ProtoUsageCard({
  usage,
  title = "Usage by protocol",
  subtitle = "VPN traffic attributed to each root protocol",
  services,
}: {
  usage: ProtoUsage;
  title?: string;
  subtitle?: string;
  services?: { label: string; up: boolean }[];
}) {
  const total = usage.xray + usage.ssh;
  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display text-sm font-semibold tracking-tight text-foreground">{title}</h3>
          <p className="mt-1 text-caption text-muted-foreground">{subtitle}</p>
        </div>
        <div className="mono text-sm font-semibold tabular-nums text-primary bg-primary/5 px-2 py-1 rounded border border-primary/10">{fmt(total)}</div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {ROWS.map((r) => {
          const bytes = usage[r.key];
          const share = total > 0 ? (bytes / total) * 100 : 0;
          return (
            <div key={r.key} className="rounded-lg border border-border bg-muted/20 p-4 transition-colors hover:border-border">
              <div className="flex items-center gap-2 mb-2">
                <div className={`h-1.5 w-1.5 rounded-full ${r.pill}`} />
                <div className="text-caption font-medium text-muted-foreground">{r.label}</div>
              </div>
              <div className={`mono text-base font-semibold tabular-nums ${bytes > 0 ? r.tone : "text-muted-foreground/50"}`}>
                {fmt(bytes)}
              </div>
              <Progress value={share} className="mt-3 h-1" />
              <div className="mono mt-2 text-micro font-medium tabular-nums text-muted-foreground/60">{share.toFixed(1)}% share</div>
            </div>
          );
        })}
      </div>

      {services?.length ? (
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <span className="text-caption font-medium text-muted-foreground/60 mr-1">System health</span>
          {services.map((s) => (
            <Badge
              key={s.label}
              variant={s.up ? "outline" : "destructive"}
              size="sm"
              className={`mono gap-1.5 rounded-md font-medium transition-colors ${s.up ? "border-success/30 bg-success/10 text-success" : ""}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${s.up ? "bg-success" : "bg-destructive"}`} />
              {s.label}
            </Badge>
          ))}
        </div>
      ) : null}
    </Card>
  );
}
