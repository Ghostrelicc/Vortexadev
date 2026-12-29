import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { ExternalLink, QrCode, RefreshCw, Send } from "lucide-react";
import { toast } from "@/lib/toast";
import { api, type MtprotoLink, type MtprotoServerLinks } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CopyButton } from "@/components/copy-button";
import { SectionCard } from "@/components/patterns/section-card";
import { CardHeaderHint } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";

type QrTarget = { server: MtprotoServerLinks; link: MtprotoLink } | null;

function MtprotoQrDialog({ target, onClose }: { target: QrTarget; onClose: () => void }) {
  const [src, setSrc] = useState("");
  const value = target?.link.https ?? "";
  useEffect(() => {
    setSrc("");
    if (!value) return;
    let alive = true;
    QRCode.toDataURL(value, { margin: 1, width: 360, errorCorrectionLevel: "M" })
      .then((u) => alive && setSrc(u))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [value]);
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="truncate text-sm">
            {target ? `Telegram proxy · ${target.server.node} · ${target.link.label}` : ""}
          </DialogTitle>
        </DialogHeader>
        <div className="grid place-items-center gap-3">
          {src ? (
            <img
              src={src}
              alt="Telegram proxy QR code"
              width={280}
              height={280}
              className="rounded-lg border border-border bg-background p-2"
            />
          ) : (
            <div className="h-[280px] w-[280px] animate-pulse rounded-lg bg-muted" />
          )}
          <p className="text-center text-xs text-muted-foreground">
            Scan with the phone camera, or open the link on a device with Telegram installed.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Telegram proxy links for one account: one row per assigned server that
 * runs the proxy, with tg:// and t.me links, a QR code and a button to give
 * the account a new secret.
 */
export function MtprotoLinks({ accountId }: { accountId: string }) {
  const qc = useQueryClient();
  const key = ["accounts", accountId, "mtproto"];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.accounts.mtproto(accountId),
    staleTime: 30_000,
  });
  const [qr, setQr] = useState<QrTarget>(null);
  const [confirm, setConfirm] = useState(false);
  const rotate = useMutation({
    mutationFn: () => api.accounts.rotateMtproto(accountId),
    onSuccess: (data) => {
      qc.setQueryData(key, data);
      qc.invalidateQueries({ queryKey: ["accounts", accountId] });
      toast.success("New secret made", {
        description: "Old links stop working once each server picks up the change. Send the new links.",
       important: true });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not make a new secret"),
  });
  const servers = q.data?.servers ?? [];
  const everyLink = servers.flatMap((s) => s.links.map((l) => `${s.node} (${l.label}): ${l.https}`)).join("\n");

  return (
    <>
      <SectionCard
        icon={Send}
        title="Telegram proxy links"
        subtitle={
          q.data?.secret ? (
            <CardHeaderHint>
              Secret <span className="mono">{q.data.secret.slice(0, 6)}…{q.data.secret.slice(-4)}</span>
            </CardHeaderHint>
          ) : undefined
        }
        meta={
          <div className="flex flex-wrap gap-2">
            {servers.length > 1 && (
              <CopyButton variant="outline" size="sm" text={everyLink} label="Copy all links" />
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => setConfirm(true)} disabled={rotate.isPending}>
              <RefreshCw className="mr-1 h-4 w-4" /> New secret
            </Button>
          </div>
        }
      >
        {q.isLoading ? (
          <div className="h-32 animate-pulse rounded-xl bg-muted" />
        ) : q.isError ? (
          <EmptyState
            inset
            icon={Send}
            title="Could not load the Telegram proxy links"
            description={q.error instanceof Error ? q.error.message : "Try again in a moment."}
          />
        ) : servers.length === 0 ? (
          <EmptyState
            inset
            icon={Send}
            title="No server offers the Telegram proxy for this account yet"
            description="Assign the account to a server where the Telegram proxy was chosen during install. Its link shows up here once that server checks in."
          />
        ) : (
          <ul className="grid gap-3">
            {servers.map((s) => (
              <li
                key={s.nodeId}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-muted/10 p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-medium">{s.node}</span>
                  <Badge variant={s.running ? "secondary" : "destructive"}>
                    {s.running ? "Running" : "Stopped"}
                  </Badge>
                  <span className="ml-auto mono text-caption text-muted-foreground">
                    {s.host}:{s.port}
                  </span>
                </div>
                {s.pendingPort ? (
                  <p className="text-xs text-muted-foreground">
                    Moving to port {s.pendingPort} — the link updates when the server picks it up.
                  </p>
                ) : null}
                {s.links.map((l) => (
                  <div key={l.mode} className="grid gap-2">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant="outline">{l.label}</Badge>
                      {l.mode === "tls" && <span>looks like a visit to {s.tlsDomain}</span>}
                    </div>
                    <code className="block break-all rounded-lg border border-border bg-background/60 p-3 font-mono text-caption leading-relaxed">
                      {l.https}
                    </code>
                    <div className="flex flex-wrap gap-2">
                      <CopyButton variant="outline" size="sm" text={l.https} label="Copy link" />
                      <CopyButton variant="outline" size="sm" text={l.tg} label="Copy tg:// link" />
                      <Button type="button" size="sm" variant="outline" onClick={() => setQr({ server: s, link: l })}>
                        <QrCode className="mr-1 h-4 w-4" /> QR code
                      </Button>
                      <Button asChild size="sm" variant="outline">
                        <a href={l.tg}>
                          <ExternalLink className="mr-1 h-4 w-4" /> Open in Telegram
                        </a>
                      </Button>
                    </div>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      <MtprotoQrDialog target={qr} onClose={() => setQr(null)} />
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Make a new secret?</AlertDialogTitle>
            <AlertDialogDescription>
              Every link this customer has now stops working. They need the new links to connect again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => rotate.mutate()}>Make new secret</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
