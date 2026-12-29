import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, HardDrive, RotateCcw, Trash2, Cloud, Send, CheckCircle2, XCircle, Loader2 } from "lucide-react";
import { useEffect, useState, Suspense } from "react";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, formatBytes, type RemoteBackupCfg } from "@/lib/api";
import { toast } from "@/lib/toast";
import { BackupsSkeleton } from "@/components/skeletons";
import { PageBody, PageHeader, GRID_3 } from "@/components/patterns/page";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { StatCard } from "@/components/patterns/stat-card";
import { EmptyState } from "@/components/patterns/empty-state";


export const Route = createFileRoute("/_authed/backups")({
  head: () => ({ meta: [
{ title: "Backups — ReignovaX VPN" },
{ name: "description", content: "Manage ReignovaX VPN panel backups and restoration." },
{ property: "og:title", content: "Backups — ReignovaX VPN" },
{ property: "og:description", content: "Manage ReignovaX VPN panel backups and restoration." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: BackupsPage,
});

type ProviderKey = "r2" | "b2" | "idrive" | "wasabi" | "aws" | "custom";

const PROVIDERS: Record<ProviderKey, { label: string; note: string; endpoint: string; region: string; pathStyle: boolean; docs: string }> = {
  r2:      { label: "Cloudflare R2 — 10 GB free",   note: "Endpoint uses your account ID.",            endpoint: "https://<ACCOUNT_ID>.r2.cloudflarestorage.com", region: "auto",       pathStyle: true,  docs: "dash.cloudflare.com → R2 → Manage API Tokens" },
  b2:      { label: "Backblaze B2 — 10 GB free",    note: "Region is in your bucket's endpoint URL.",  endpoint: "https://s3.us-west-004.backblazeb2.com",        region: "us-west-004", pathStyle: true,  docs: "backblaze.com → App Keys" },
  idrive:  { label: "iDrive e2 — 10 GB free",       note: "Copy the S3 endpoint from bucket details.", endpoint: "https://<region>.idrivee2-XX.com",              region: "us-east-1",   pathStyle: true,  docs: "idrive.com/e2 → Access Keys" },
  wasabi:  { label: "Wasabi — paid (30-day trial)", note: "Cheapest paid option, S3 API.",             endpoint: "https://s3.us-east-1.wasabisys.com",            region: "us-east-1",   pathStyle: true,  docs: "wasabi.com → Access Keys" },
  aws:     { label: "Amazon S3",                    note: "Standard AWS S3.",                          endpoint: "https://s3.amazonaws.com",                      region: "us-east-1",   pathStyle: false, docs: "AWS IAM → Access Keys" },
  custom:  { label: "Custom (MinIO / any S3)",      note: "Any S3-compatible endpoint.",               endpoint: "",                                              region: "us-east-1",   pathStyle: true,  docs: "Refer to your provider's docs" },
};



function BackupsPage() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["backups"], queryFn: () => api.backups.list(), placeholderData: (prev) => prev });
  const { data: remote } = useQuery({ queryKey: ["backups", "remote"], queryFn: () => api.backups.remoteGet(), placeholderData: (prev) => prev });

  const create = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: (dest: "local" | "telegram" | "s3") => api.backups.create(dest),
    onSuccess: (r: any) => {
      qc.invalidateQueries({ queryKey: ["backups"] });
      if (r?.remote?.ok) toast.success(`Backup created + uploaded (${r.remote.status})`, { important: true });
      else if (r?.remote && !r.remote.ok) toast.warning(`Backup created — remote upload failed: ${r.remote.error || r.remote.status}`);
      else if (r?.telegramDelivered === true) toast.success("Backup created and sent to Telegram", { important: true });
      else if (r?.telegramDelivered === false) toast.warning("Backup saved locally. Telegram delivery failed.");
      else toast.success("Backup created", { important: true });
    },
  });
  const restore = useMutation({
    mutationFn: (id: string) => api.backups.restore(id),
    onSuccess: () => toast.success("Restore complete", { important: true }),
    onError: (e: Error) => toast.error(e?.message || "Restore failed — nothing was restored"),
  });
  const remove  = useMutation({
    mutationFn: (id: string) => api.backups.remove(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["backups"] }); toast.success("Deleted", { important: true }); },
    onError: (e: Error) => toast.error(e?.message || "Delete failed"),
  });

  return (
    <PageBody>
      <PageHeader icon={HardDrive} title="Backups" actions={<div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => create.mutate("telegram")} disabled={create.isPending}><Send className="size-3.5" /> Telegram</Button><Button size="sm" variant="outline" onClick={() => create.mutate("s3")} disabled={create.isPending || !remote?.enabled}><Cloud className="size-3.5" /> Remote</Button><Button size="sm" onClick={() => create.mutate("local")} loading={create.isPending}><HardDrive className="size-3.5" /> Create backup</Button></div>} />

      <div className={GRID_3}>
        <StatCard icon={Cloud} label="Remote storage" value={remote?.enabled ? "Enabled" : "Disabled"} tone={remote?.enabled ? "success" : "info"} />
        <StatCard icon={HardDrive} label="Storage used" value={formatBytes((data ?? []).reduce((s, b) => s + b.sizeBytes, 0))} tone="primary" />
        <StatCard
          label="Total backups"
          value={data?.length ?? 0}
          tone="success"
        />
      </div>

      <Card className="overflow-hidden border-border/60 bg-card/70 p-0 backdrop-blur">
        <CardHeaderRow title="Backup history" />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Created</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Destination</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(data ?? []).map((b) => (
              <TableRow key={b.id}>
                <TableCell className="mono text-xs">{new Date(b.createdAt).toLocaleString()}</TableCell>
                <TableCell><Badge variant="outline">{b.kind}</Badge></TableCell>
                <TableCell><Badge variant="outline" className="capitalize">{b.destination}</Badge></TableCell>
                <TableCell className="mono text-xs tabular-nums">{formatBytes(b.sizeBytes)}</TableCell>
                <TableCell>
                  <Badge variant="outline"
                    className={b.status === "ready" ? "border-primary/40 text-primary" : b.status === "failed" ? "border-destructive/40 text-destructive" : "border-warning/40 text-warning"}>
                    {b.status}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <Button asChild variant="ghost" size="icon">
                    <a href={api.backups.downloadUrl(b.id)} aria-label="Download backup" title="Download backup"><Download className="h-4 w-4" /></a>
                  </Button>
                  <Button variant="ghost" size="icon" title="Restore" onClick={() => { if (confirm("Restore this backup? Current data will be replaced.")) restore.mutate(b.id); }}>
                    <RotateCcw className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="icon" title="Delete" onClick={() => { if (confirm("Delete backup?")) remove.mutate(b.id); }}>
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {(!data || data.length === 0) && (
          <EmptyState inset title="No backups yet" description="Create a manual backup above to get started." />
        )}
      </Card>
      <RemoteStorageCard cfg={remote} onSaved={() => qc.invalidateQueries({ queryKey: ["backups", "remote"] })} />
    </PageBody>
  );
}

function RemoteStorageCard({ cfg, onSaved }: { cfg?: RemoteBackupCfg; onSaved: () => void }) {
  const [local, setLocal] = useState<RemoteBackupCfg & { secretAccessKey?: string }>({
    enabled: false, provider: "r2", endpoint: "", region: "auto", bucket: "",
    prefix: "grvpn-backups/", accessKeyId: "", pathStyle: true, secretAccessKey: "",
  });
  const [testing, setTesting] = useState<null | { ok: boolean; msg: string }>(null);

  useEffect(() => {
    if (cfg) setLocal((prev) => ({ ...prev, ...cfg, secretAccessKey: "" }));
  }, [cfg]);

  const save = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
    mutationFn: () => api.backups.remoteSet(local),
    onSuccess: () => { toast.success("Remote storage saved", { important: true }); onSaved(); },
  });

  const test = async () => {
    setTesting(null);
    try {
      const r = await api.backups.remoteTest();
      setTesting({ ok: !!r.ok, msg: r.ok ? `OK · HTTP ${r.status}` : `HTTP ${r.status} · ${r.detail || ""}` });
    } catch (e: any) {
      setTesting({ ok: false, msg: e?.message || String(e) });
    }
  };

  const applyPreset = (p: ProviderKey) => {
    const preset = PROVIDERS[p];
    setLocal((s) => ({
      ...s,
      provider: p,
      endpoint: s.endpoint && s.provider === p ? s.endpoint : preset.endpoint,
      region: s.region && s.provider === p ? s.region : preset.region,
      pathStyle: preset.pathStyle,
    }));
  };

  const preset = PROVIDERS[(local.provider as ProviderKey) || "b2"] || PROVIDERS.custom;

  return (
    <section className="border-t border-border">
      <CardHeaderRow
        icon={Cloud}
        title="Remote storage"
        meta={
          <div className="flex items-center gap-2">
            <Label htmlFor="rb-enabled" className="text-xs text-muted-foreground">Enabled</Label>
            <Switch id="rb-enabled" checked={local.enabled} onCheckedChange={(v) => setLocal((s) => ({ ...s, enabled: v }))} />
          </div>
        }
      />

      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <div>
          <Label className="text-xs">Provider</Label>
          <Select value={local.provider as string} onValueChange={(v) => applyPreset(v as ProviderKey)}>
            <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(PROVIDERS) as ProviderKey[]).map((k) => (
                <SelectItem key={k} value={k}>{PROVIDERS[k].label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="mt-1 text-xs text-muted-foreground">{preset.note} · Get keys: {preset.docs}</p>
        </div>
        <div>
          <Label className="text-xs">Bucket</Label>
          <Input className="mt-1 mono text-xs" value={local.bucket} onChange={(e) => setLocal((s) => ({ ...s, bucket: e.target.value }))} placeholder="my-grvpn-backups" />
        </div>
        <div className="sm:col-span-2">
          <Label className="text-xs">Endpoint URL</Label>
          <Input className="mt-1 mono text-xs" value={local.endpoint} onChange={(e) => setLocal((s) => ({ ...s, endpoint: e.target.value }))} placeholder={preset.endpoint} />
        </div>
        <div>
          <Label className="text-xs">Region</Label>
          <Input className="mt-1 mono text-xs" value={local.region} onChange={(e) => setLocal((s) => ({ ...s, region: e.target.value }))} placeholder="auto" />
        </div>
        <div>
          <Label className="text-xs">Key prefix (folder)</Label>
          <Input className="mt-1 mono text-xs" value={local.prefix} onChange={(e) => setLocal((s) => ({ ...s, prefix: e.target.value }))} placeholder="grvpn-backups/" />
        </div>
        <div>
          <Label className="text-xs">Access Key ID</Label>
          <Input className="mt-1 mono text-xs" value={local.accessKeyId} onChange={(e) => setLocal((s) => ({ ...s, accessKeyId: e.target.value }))} />
        </div>
        <div>
          <Label className="text-xs">Secret Access Key {cfg?.hasSecret && <span className="text-muted-foreground">· stored — leave blank to keep</span>}</Label>
          <Input type="password" className="mt-1 mono text-xs" value={local.secretAccessKey || ""} onChange={(e) => setLocal((s) => ({ ...s, secretAccessKey: e.target.value }))} placeholder={cfg?.hasSecret ? "••••••••" : ""} />
        </div>
        <div className="flex items-center gap-2 sm:col-span-2">
          <Switch id="rb-path" checked={local.pathStyle} onCheckedChange={(v) => setLocal((s) => ({ ...s, pathStyle: v }))} />
          <Label htmlFor="rb-path" className="text-xs">Path-style addressing (required for R2 / B2 / MinIO)</Label>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-4 pb-4">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
          {save.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save
        </Button>
        <Button size="sm" variant="outline" onClick={test} disabled={!cfg?.hasSecret && !local.secretAccessKey}>
          Test upload
        </Button>
        {testing && (
          <span className={`inline-flex items-center gap-1 text-xs ${testing.ok ? "text-primary" : "text-destructive"}`}>
            {testing.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
            {testing.msg}
          </span>
        )}
      </div>
    </section>
  );
}
