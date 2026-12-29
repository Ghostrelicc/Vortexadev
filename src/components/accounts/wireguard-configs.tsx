import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { Download, KeyRound, QrCode, SlidersHorizontal } from "lucide-react";
import { toast } from "@/lib/toast";
import { api, type WgClientOptions, type WireguardConfig } from "@/lib/api";
import { WgClientOptionsFields } from "@/components/accounts/wg-client-options";
import { compactWgOptions, wgOptionsError } from "@/lib/wg-options";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton } from "@/components/copy-button";
import { SectionCard } from "@/components/patterns/section-card";
import { CardHeaderHint } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";

/** Save a WireGuard config as a .conf file the apps can import. */
function downloadConf(cfg: WireguardConfig) {
  const blob = new Blob([cfg.conf], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = cfg.filename || "wireguard.conf";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type QrMode = "conf" | "link";

function WireguardQrDialog({ cfg, onClose }: { cfg: WireguardConfig | null; onClose: () => void }) {
  const [mode, setMode] = useState<QrMode>("conf");
  const [src, setSrc] = useState("");
  const value = cfg ? (mode === "conf" ? cfg.conf : cfg.vpnLink) : "";
  useEffect(() => {
    setSrc("");
    if (!value) return;
    let alive = true;
    QRCode.toDataURL(value, { margin: 1, width: 360, errorCorrectionLevel: "L" })
      .then((u) => alive && setSrc(u))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [value]);
  useEffect(() => {
    if (cfg) setMode("conf");
  }, [cfg]);
  return (
    <Dialog open={!!cfg} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="truncate text-sm">
            {cfg ? `${cfg.flavor} · ${cfg.node}` : ""}
          </DialogTitle>
        </DialogHeader>
        <Tabs value={mode} onValueChange={(v) => setMode(v as QrMode)}>
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="conf" className="text-xs">
              {cfg?.kind === "awg" ? "AmneziaWG app" : "WireGuard app"}
            </TabsTrigger>
            <TabsTrigger value="link" className="text-xs">Amnezia VPN app</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="grid place-items-center gap-3">
          {src ? (
            <img
              src={src}
              alt={mode === "conf" ? "WireGuard config QR code" : "Amnezia link QR code"}
              width={280}
              height={280}
              className="rounded-lg border border-border bg-background p-2"
            />
          ) : (
            <div className="h-[280px] w-[280px] animate-pulse rounded-lg bg-muted" />
          )}
          <p className="text-center text-xs text-muted-foreground">
            {mode === "conf"
              ? "Scan with the app's “Add tunnel → Scan QR code”."
              : "Scan in Amnezia VPN, or copy the vpn:// link and paste it there."}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** This account's own MTU / DNS / keepalive / AllowedIPs (and AWG junk values). */
function WireguardAccountSettings({
  accountId,
  kind,
  saved,
}: {
  accountId: string;
  kind: "wg" | "awg";
  saved: WgClientOptions;
}) {
  const qc = useQueryClient();
  const defaults = useQuery({
    queryKey: ["routing", "wireguard"],
    queryFn: () => api.nodes.getWireguard(),
    staleTime: 60_000,
  });
  const [v, setV] = useState<WgClientOptions>(saved);
  const savedKey = JSON.stringify(saved);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setV(JSON.parse(savedKey) as WgClientOptions), [savedKey]);
  const error = wgOptionsError(v);
  const save = useMutation({
    mutationFn: () => api.accounts.update(accountId, { wgSettings: compactWgOptions(v) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounts", accountId] });
      toast.success("Connection settings saved", { description: "Send the customer the new config." , important: true });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  });
  return (
    <SectionCard icon={SlidersHorizontal} title="Connection settings">
      <WgClientOptionsFields
        kind={kind}
        idPrefix={`acc-${accountId}`}
        value={v}
        onChange={setV}
        defaults={defaults.data}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" onClick={() => save.mutate()} disabled={save.isPending || !!error}>
          {save.isPending ? "Saving…" : "Save settings"}
        </Button>
        {error && <span className="text-xs text-destructive">{error}</span>}
      </div>
    </SectionCard>
  );
}

/**
 * WireGuard / AmneziaWG configs for one account: one card per assigned
 * server, each with the .conf text, a download button, a QR code and the
 * Amnezia vpn:// link, plus the account's own connection settings.
 */
export function WireguardConfigs({ accountId }: { accountId: string }) {
  const q = useQuery({
    queryKey: ["accounts", accountId, "wireguard"],
    queryFn: () => api.accounts.wireguard(accountId),
    staleTime: 30_000,
  });
  const [qr, setQr] = useState<WireguardConfig | null>(null);
  const configs = q.data?.configs ?? [];
  const flavor = q.data?.kind === "awg" ? "AmneziaWG" : "WireGuard";

  return (
    <>
    <SectionCard
      icon={KeyRound}
      title={`${flavor} configs`}
      subtitle={
        q.data ? <CardHeaderHint>Tunnel address {q.data.address}</CardHeaderHint> : undefined
      }
    >
      {q.isLoading ? (
        <div className="h-32 animate-pulse rounded-xl bg-muted" />
      ) : q.isError ? (
        <EmptyState
          inset
          icon={KeyRound}
          title={`Could not load the ${flavor} configs`}
          description={q.error instanceof Error ? q.error.message : "Try again in a moment."}
        />
      ) : configs.length === 0 ? (
        <EmptyState
          inset
          icon={KeyRound}
          title={`No server offers ${flavor} for this account yet`}
          description={`Assign the account to a server where ${flavor} was chosen during install. Its config shows up here once that server checks in.`}
        />
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {configs.map((cfg) => (
            <li
              key={`${cfg.nodeId}-${cfg.kind}`}
              className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-muted/10 p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={cfg.kind === "awg" ? "default" : "secondary"}>{cfg.flavor}</Badge>
                <span className="min-w-0 truncate text-sm font-medium">{cfg.node}</span>
                <span className="ml-auto mono text-caption text-muted-foreground">{cfg.endpoint}</span>
              </div>
              <pre className="max-h-48 overflow-auto whitespace-pre rounded-lg border border-border bg-background/60 p-3 font-mono text-caption leading-relaxed">
                {cfg.conf}
              </pre>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => downloadConf(cfg)}>
                  <Download className="mr-1 h-4 w-4" /> Download .conf
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setQr(cfg)}>
                  <QrCode className="mr-1 h-4 w-4" /> QR code
                </Button>
                <CopyButton variant="outline" size="sm" text={cfg.conf} label="Copy config" />
                <CopyButton variant="outline" size="sm" text={cfg.vpnLink} label="Copy vpn:// link" />
              </div>
            </li>
          ))}
        </ul>
      )}
      <WireguardQrDialog cfg={qr} onClose={() => setQr(null)} />
    </SectionCard>
    {q.data && <WireguardAccountSettings accountId={accountId} kind={q.data.kind} saved={q.data.settings ?? {}} />}
    </>
  );
}
