// Reusable "Connection Profile" card: glass surface, responsive, the raw
// connection string lives in a wrapped/scrollable region behind a sticky
// copy button, and protocol/transport/TLS/port/host/etc. only show once the
// admin expands "Advanced".
import { useState } from "react";
import { ChevronDown, Globe2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import { CopyButton } from "@/components/copy-button";
import { cn } from "@/lib/utils";
import type { ConnectionProfile } from "@/lib/api";

export function AddressProfileCard({
  profile,
  protocol,
  transport,
  tls,
}: {
  profile: ConnectionProfile;
  protocol: string;
  transport: string;
  tls: "TLS" | "NTLS";
}) {
  const [open, setOpen] = useState(false);
  return (
    <Card className="relative flex flex-col overflow-hidden border-border/60 bg-card/70 backdrop-blur">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-primary/40" />
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 p-3 sm:flex">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Globe2 className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="truncate text-sm font-medium">{profile.label}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <ProtocolBadge protocol={protocol} size="xs" />
            <Badge variant="outline" className="mono text-micro">{transport}</Badge>
            <Badge variant="outline" className={cn("mono text-micro", tls === "TLS" ? "text-success border-success/40" : "text-muted-foreground")}>{tls}</Badge>
          </div>
        </div>
        <div className="shrink-0">
          <CopyButton variant="outline" size="sm" text={profile.link} className="sticky top-14" />
        </div>
      </div>

      <div className="border-t border-border/60 bg-background/40 px-3 py-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center justify-between text-left text-xs text-muted-foreground hover:text-foreground"
        >
          <span>Advanced</span>
          <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")} />
        </button>
        {open && (
          <div className="mt-2 space-y-2">
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-caption sm:grid-cols-3">
              <Field label="Protocol" value={protocol.toUpperCase()} />
              <Field label="Transport" value={transport.toUpperCase()} />
              <Field label="TLS" value={tls} />
              <Field label="Port" value={String(profile.port)} />
              <Field label="Host" value={profile.host} />
              <Field label="SNI" value={profile.security === "tls" ? profile.host : "—"} />
              <Field label="Path" value={profile.path ?? "—"} />
              <Field label="Flow" value="—" />
              <Field label="Network" value={profile.network} />
              <Field label="Security" value={profile.security} />
            </dl>
            <div className="max-h-24 overflow-y-auto overflow-x-hidden rounded-md border border-border/60 bg-muted/30 p-2">
              <code className="mono block break-all text-micro leading-relaxed text-muted-foreground">
                {profile.text}
              </code>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-micro font-medium text-muted-foreground/70">{label}</div>
      <div className="mono truncate text-caption">{value}</div>
    </div>
  );
}
