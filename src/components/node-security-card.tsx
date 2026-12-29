import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Plus, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { toast } from "@/lib/toast";
import { SectionCard } from "@/components/patterns/section-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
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
import { nodeRpc, type NodeRow } from "@/lib/nodes-store";
import { api } from "@/lib/api";
import { scopeAllowsNode } from "@/lib/account-node-scope-store";

type RealityView = {
  ok?: boolean;
  local?: boolean;
  publicKey?: string;
  xhttpPublicKey?: string;
  shortIds?: string[];
  serverNames?: string[];
  dest?: string;
  error?: string;
};

const SID_RE = /^(?:[0-9a-f]{2}){4,8}$/;
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const DEST_RE = /^[a-z0-9.-]+:\d{1,5}$/;

function randomShortId(): string {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function NodeSecurityCard({ row }: { row: NodeRow }) {
  const qc = useQueryClient();
  const [rotating, setRotating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [newSid, setNewSid] = useState("");
  const [dest, setDest] = useState<string | null>(null);
  const [names, setNames] = useState<string | null>(null);
  const key = ["node-reality", row.id];

  const realityQ = useQuery({
    queryKey: key,
    enabled: !row.isMaster,
    queryFn: async (): Promise<RealityView> => {
      const r = await nodeRpc(row, "reality.view", {});
      return (r.data?.node ?? r.data ?? { ok: false, error: r.detail }) as RealityView;
    },
    staleTime: 30_000,
  });
  const accountsQ = useQuery({ queryKey: ["accounts"], queryFn: () => api.accounts.list() });
  const affected = useMemo(
    () =>
      (accountsQ.data ?? []).filter((a) =>
        scopeAllowsNode(a, row.id, { uuid: row.uuid, provisioned: true }),
      ) as { id: string; username?: string; name?: string }[],
    [accountsQ.data, row.id, row.uuid],
  );

  const view = realityQ.data;
  const call = async (method: string, payload: Record<string, unknown>, ok: string) => {
    setBusy(true);
    const r = await nodeRpc(row, method, payload, { timeoutMs: 30_000 });
    setBusy(false);
    const body = (r.data?.node ?? r.data ?? {}) as RealityView;
    if (!r.ok || body.ok === false) {
      toast.error(body.error || r.detail || "Node rejected the change");
      return false;
    }
    qc.setQueryData(key, body);
    toast.success(ok, { important: true });
    return true;
  };

  const rotate = async () => {
    setRotating(true);
    const r = await nodeRpc(row, "agent.rotate_key", {}, { timeoutMs: 60_000 });
    setRotating(false);
    if (r.ok) toast.success("Node key rotated and confirmed — the old key is no longer accepted", { important: true });
    else toast.error(r.detail || "Key rotation did not complete; the old key is still valid");
  };

  const sids = view?.shortIds ?? [];
  const destValue = dest ?? view?.dest ?? "";
  const namesValue = names ?? (view?.serverNames ?? []).join(", ");
  const destOk = !destValue || DEST_RE.test(destValue.trim().toLowerCase());
  const nameList = namesValue.split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const namesOk = nameList.length > 0 && nameList.every((n) => NAME_RE.test(n));

  if (row.isMaster) return null;

  return (
    <SectionCard
      title="Security keys"
      subtitle="Panel-to-node key and this node's REALITY keys."
      icon={KeyRound}
    >
      <div className="space-y-6">
        <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold">Node authentication key</h4>
              <p className="text-xs text-muted-foreground">
                Unique to this node. Only a hash-protected copy is kept; it is never shown again.
              </p>
            </div>
            <Button size="sm" variant="outline" className="gap-1" onClick={rotate} disabled={rotating}>
              {rotating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Rotate key
            </Button>
          </div>
        </section>

        <div className="border-t border-border/60" />

        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold">REALITY</h4>
              <p className="text-xs text-muted-foreground">The private key stays on the node. Only the public key is shared.</p>
            </div>
            <div className="flex items-center gap-2">
              {view?.local === false && <Badge variant="outline">Shared legacy keys</Badge>}
              {view?.local && <Badge variant="outline" className="gap-1"><ShieldCheck className="h-3 w-3" />Per-node keys</Badge>}
              <Button size="sm" variant="outline" className="gap-1 text-destructive" disabled={busy} onClick={() => setConfirmRegen(true)}>
                <RefreshCw className="h-3.5 w-3.5" /> Regenerate REALITY keys
              </Button>
            </div>
          </div>

          {realityQ.isLoading ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</div>
          ) : view?.ok === false ? (
            <p className="text-xs text-destructive">{view.error || "This node does not support per-node REALITY yet — update the agent."}</p>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label>Public key</Label>
                <div className="rounded-md border border-border/60 bg-muted/20 px-3 py-2 font-mono text-xs break-all">{view?.publicKey || "—"}</div>
              </div>

              <div className="space-y-1.5">
                <Label>Short IDs</Label>
                <div className="flex flex-wrap gap-1.5">
                  {sids.map((s) => (
                    <Badge key={s} variant="outline" className="gap-1 font-mono">
                      {s}
                      <button
                        type="button"
                        aria-label={`Remove ${s}`}
                        disabled={busy || sids.length <= 1}
                        onClick={() => call("reality.short_ids", { remove: [s] }, "Short ID removed")}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Input
                    value={newSid}
                    onChange={(e) => setNewSid(e.target.value.toLowerCase())}
                    placeholder="8–16 hex characters"
                    className="h-8 font-mono text-xs"
                  />
                  <Button size="sm" variant="outline" onClick={() => setNewSid(randomShortId())}>Random</Button>
                  <Button
                    size="sm"
                    className="gap-1"
                    disabled={busy || !SID_RE.test(newSid)}
                    onClick={async () => { if (await call("reality.short_ids", { add: [newSid] }, "Short ID added")) setNewSid(""); }}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </Button>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Dest</Label>
                  <Input value={destValue} onChange={(e) => setDest(e.target.value)} placeholder="www.example.com:443" className="h-8 font-mono text-xs" />
                  {!destOk && <p className="text-xs text-destructive">Use host:port.</p>}
                </div>
                <div className="space-y-1.5">
                  <Label>Server names</Label>
                  <Input value={namesValue} onChange={(e) => setNames(e.target.value)} placeholder="www.example.com" className="h-8 font-mono text-xs" />
                  {!namesOk && <p className="text-xs text-destructive">At least one valid hostname.</p>}
                </div>
              </div>
              <div className="flex justify-end">
                <Button
                  size="sm"
                  disabled={busy || !destOk || !namesOk}
                  onClick={async () => {
                    if (await call("reality.settings", { dest: destValue.trim().toLowerCase(), serverNames: nameList }, "REALITY settings saved (dest checked for TLS 1.3)")) {
                      setDest(null);
                      setNames(null);
                    }
                  }}
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Save REALITY settings
                </Button>
              </div>
            </>
          )}
        </section>
      </div>

      <AlertDialog open={confirmRegen} onOpenChange={setConfirmRegen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Regenerate REALITY keys?</AlertDialogTitle>
            <AlertDialogDescription>
              Existing REALITY clients on this node stop working until they refresh their subscription or config.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="max-h-48 overflow-auto rounded-md border border-border/60 p-2 text-xs">
            <div className="mb-1 font-semibold">Affected accounts ({affected.length})</div>
            {affected.length === 0 ? (
              <div className="text-muted-foreground">No accounts are assigned to this node.</div>
            ) : (
              affected.map((a) => <div key={a.id} className="font-mono">{a.username || a.name || a.id}</div>)
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void call("reality.regenerate", {}, "New REALITY keys generated — clients must update")}
            >
              <Trash2 className="mr-1 h-3.5 w-3.5" /> Regenerate
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  );
}
