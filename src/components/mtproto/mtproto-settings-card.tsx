import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Megaphone, Send, Server } from "lucide-react";
import { toast } from "@/lib/toast";
import { api, type MtprotoSettings } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberField } from "@/components/ui/number-field";
import { Switch } from "@/components/ui/switch";
import { SectionCard } from "@/components/patterns/section-card";
import { EmptyState } from "@/components/patterns/empty-state";
import { MTP_DEFAULTS, mtpSettingsError } from "@/lib/mtproto-options";

const MTP_QUERY_KEY = ["routing", "mtproto"] as const;

function num(raw: string): number | undefined {
  if (!raw.trim()) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** Telegram Proxy page: port, fake-TLS domain, sponsored channel, per-server overrides. */
export function MtprotoSettingsCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: MTP_QUERY_KEY, queryFn: () => api.nodes.getMtproto() });
  const [f, setF] = useState<MtprotoSettings>(MTP_DEFAULTS);
  useEffect(() => {
    if (!q.data) return;
    const { servers: _servers, ...rest } = q.data;
    setF({ ...MTP_DEFAULTS, ...rest, nodes: rest.nodes ?? {} });
  }, [q.data]);

  const error = mtpSettingsError(f);
  const save = useMutation({
    mutationFn: () => api.nodes.saveMtproto({ ...f, adTag: f.adTag.trim().toLowerCase() }),
    onSuccess: (saved) => {
      qc.setQueryData(MTP_QUERY_KEY, saved);
      qc.invalidateQueries({ queryKey: ["accounts"] });
      toast.success("Telegram proxy settings saved", {
        description: "Servers apply them within a few seconds. After a port change, send customers their new links.",
       important: true });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  });

  const setNode = (nodeId: string, patch: { port?: number; adTag?: string }) => {
    const cur = { ...(f.nodes[nodeId] ?? {}), ...patch };
    const clean: { port?: number; adTag?: string } = {};
    if (cur.port !== undefined) clean.port = cur.port;
    if (cur.adTag && cur.adTag.trim()) clean.adTag = cur.adTag;
    const nodes = { ...f.nodes };
    if (Object.keys(clean).length) nodes[nodeId] = clean;
    else delete nodes[nodeId];
    setF({ ...f, nodes });
  };

  const servers = q.data?.servers ?? [];

  return (
    <>
      <SectionCard icon={Send} title="Proxy settings">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="mtp-port">TCP port</Label>
            <NumberField
              id="mtp-port"
              min={1}
              max={65535}
              placeholder={String(MTP_DEFAULTS.port)}
              value={f.port || ""}
              onChange={(e) => setF({ ...f, port: num(e.target.value) ?? 0 })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mtp-domain">Fake-TLS website</Label>
            <Input
              id="mtp-domain"
              className="mono"
              placeholder="www.google.com"
              value={f.tlsDomain}
              onChange={(e) => setF({ ...f, tlsDomain: e.target.value.trim() })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mtp-conns">Connections per device</Label>
            <NumberField
              id="mtp-conns"
              min={1}
              max={64}
              value={f.connsPerDevice || ""}
              onChange={(e) => setF({ ...f, connsPerDevice: num(e.target.value) ?? 0 })}
            />
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/10 p-3">
            <div>
              <div className="text-sm font-medium">Fake-TLS links (ee…)</div>
              <div className="text-xs text-muted-foreground">Look like a normal visit to the website above. Hardest to block.</div>
            </div>
            <Switch aria-label="Fake-TLS links" checked={f.tls} onCheckedChange={(v) => setF({ ...f, tls: v })} />
          </label>
          <label className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/10 p-3">
            <div>
              <div className="text-sm font-medium">Secure links (dd…)</div>
              <div className="text-xs text-muted-foreground">For older Telegram apps that do not support Fake-TLS.</div>
            </div>
            <Switch aria-label="Secure links" checked={f.secure} onCheckedChange={(v) => setF({ ...f, secure: v })} />
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          Every server with the Telegram proxy switches to this port and opens it in its firewall. If your cloud
          provider has its own firewall, open the TCP port there too. Each account's device limit allows this many
          connections per device.
        </p>
      </SectionCard>

      <SectionCard icon={Megaphone} title="Sponsored channel (ads)">
        <div className="space-y-1.5">
          <Label htmlFor="mtp-adtag">Ad tag</Label>
          <Input
            id="mtp-adtag"
            className="mono"
            placeholder="32 characters from @MTProxybot — leave empty for no ads"
            value={f.adTag}
            onChange={(e) => setF({ ...f, adTag: e.target.value.trim() })}
          />
        </div>
        <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
          <li>Open @MTProxybot in Telegram and send /newproxy.</li>
          <li>Send it one of your server addresses with the port (for example 203.0.113.5:{f.port || MTP_DEFAULTS.port}).</li>
          <li>Send it the secret of any proxy account (shown on that account's page).</li>
          <li>Use /myproxies → Set promotion to pick your channel, then paste the tag it gives you here.</li>
        </ol>
        <p className="text-xs text-muted-foreground">
          Customers then see your channel pinned at the top of their chat list while they use the proxy.
        </p>
      </SectionCard>

      <SectionCard icon={Server} title="Servers">
        {q.isLoading ? (
          <div className="h-24 animate-pulse rounded-xl bg-muted" />
        ) : servers.length === 0 ? (
          <EmptyState inset icon={Server} title="No servers yet" description="Add a server first." />
        ) : (
          <ul className="grid gap-2">
            {servers.map((s) => {
              const over = f.nodes[s.nodeId] ?? {};
              return (
                <li
                  key={s.nodeId}
                  className="grid gap-3 rounded-xl border border-border bg-muted/10 p-3 lg:grid-cols-[minmax(0,1fr)_9rem_minmax(0,18rem)] lg:items-end"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">{s.label}</span>
                      {!s.installed ? (
                        <Badge variant="outline">Not installed</Badge>
                      ) : s.running ? (
                        <Badge variant="secondary">Running</Badge>
                      ) : (
                        <Badge variant="destructive">Stopped</Badge>
                      )}
                      {s.adTag && <Badge variant="outline">Ads on</Badge>}
                    </div>
                    <div className="mono text-caption text-muted-foreground">
                      {s.installed ? `${s.host}:${s.port} · ${s.users} account${s.users === 1 ? "" : "s"}` : s.host}
                      {s.installed && s.port !== s.wantPort ? ` · moving to ${s.wantPort}` : ""}
                    </div>
                    {!s.installed && (
                      <div className="text-caption text-muted-foreground">
                        Reinstall this server and answer yes to "Install Telegram MTProto proxy".
                      </div>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`mtp-port-${s.nodeId}`} className="text-xs">Own port</Label>
                    <NumberField
                      id={`mtp-port-${s.nodeId}`}
                      min={1}
                      max={65535}
                      placeholder={String(f.port || MTP_DEFAULTS.port)}
                      value={over.port ?? ""}
                      onChange={(e) => setNode(s.nodeId, { port: num(e.target.value) })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`mtp-tag-${s.nodeId}`} className="text-xs">Own ad tag</Label>
                    <Input
                      id={`mtp-tag-${s.nodeId}`}
                      className="mono"
                      placeholder={f.adTag ? "same as above" : "none"}
                      value={over.adTag ?? ""}
                      onChange={(e) => setNode(s.nodeId, { adTag: e.target.value.trim() })}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          Leave a server's fields empty to use the values above. If you registered servers with @MTProxybot one by
          one, paste each server's own tag here.
        </p>
      </SectionCard>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => save.mutate()} disabled={save.isPending || q.isLoading || !!error}>
          {save.isPending ? "Saving…" : "Save Telegram proxy settings"}
        </Button>
        {error && <span className="text-xs text-destructive">{error}</span>}
      </div>
    </>
  );
}
