import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Globe, Save, ShieldCheck } from "lucide-react";
import { api, type PanelSettings } from "@/lib/api";
import { listNodes, upsertNode, pushNodeConfig, type NodeRow } from "@/lib/nodes-store";
import {
  getProtoRoots, setProtoRoot, listTlsDomains, type Proto,
} from "@/lib/node-proto-roots-store";
import { issueNodeCerts } from "@/lib/nodes-store";
import { ShieldAlert, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { DomainCombobox } from "@/components/domain-combobox";
import { nodeDomainOptions } from "@/lib/node-host-entries-store";

export function NodeNetworkCard({ row, onRowChange }: { row: NodeRow; onRowChange?: (n: NodeRow) => void }) {
  const isMaster = !!row.isMaster;
  const nodeId = row.id;
  const qc = useQueryClient();
  const { data: s } = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get(), enabled: isMaster });

  const initialRoot = useMemo(() => {
    if (isMaster && s) {
      const vpn = (s.vpnUsePanelDomain === false && s.vpnDomain ? s.vpnDomain : s.domain) || "";
      return vpn.trim();
    }
    return (row.vpnDomain || row.panelDomain || "").trim();
  }, [isMaster, s, row]);

  const [rootDomain, setRootDomain] = useState(initialRoot);
  useEffect(() => { setRootDomain(initialRoot); }, [initialRoot]);

  // Bumped whenever a per-protocol / per-slot domain is saved so the grid and
  // the certificate panel re-read the store.
  const [rev, setRev] = useState(0);

  const rootMut = useMutation({
    mutationFn: (d: string) => api.settings.save({ vpnDomain: d, vpnUsePanelDomain: false } as Partial<PanelSettings>),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
    onError: (e: any) => toast.error(e?.message || "Failed to save"),
  });

  const saveRoot = async () => {
    const val = rootDomain.trim();
    if (isMaster) {
      await rootMut.mutateAsync(val);
      toast.success("Root VPN domain updated.");
      return;
    }
    // The prop can lag the registry while heartbeat/config cards update other
    // fields. Patch the latest canonical row so this one-field edit cannot
    // roll back domains or traffic limits.
    const current = listNodes().find((node) => node.id === row.id) ?? row;
    const next: NodeRow = { ...current, vpnDomain: val };
    // Admin edit: may legitimately blank the VPN domain.
    upsertNode(next, { adminEdit: true });
    onRowChange?.(next);
    const tid = toast.loading("Pushing root domain to node…");
    const res = await pushNodeConfig(next);
    const alerts = await import("@/lib/node-alerts-store");
    if (res.ok) {
      alerts.clearNodeAlert(`push:${next.id}`);
      toast.success("Root VPN domain updated on the node.", { id: tid });
    } else {
      alerts.raiseNodeAlert({
        id: `push:${next.id}`, nodeId: next.id, severity: "critical",
        label: "Node config push failed", detail: res.detail,
      });
      // Keep the saved domain. Rolling it back here is what erased a newly
      // added domain whenever the node was busy (updating, restarting); the
      // panel builds configs from it and the next push applies it on the node.
      toast.error(`Domain saved, but the node did not accept it yet: ${res.detail}`, { id: tid });
    }
  };

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-semibold tracking-tight text-foreground flex items-center gap-1.5">
            <Globe className="h-4 w-4 text-primary" /> Network
          </h2>
        </div>
        <Badge variant="outline" className="mono text-xs">
          <ShieldCheck className="h-3 w-3 mr-1" /> TLS
        </Badge>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <div className="space-y-1.5">
          <Label className="text-[10px] font-medium text-muted-foreground">Root VPN domain</Label>
          <Input
            className="mono text-sm"
            placeholder="e.g. sg-01.example.com"
            value={rootDomain}
            onChange={(e) => setRootDomain(e.target.value)}
          />
        </div>
        <Button onClick={saveRoot} disabled={rootMut.isPending || rootDomain.trim() === initialRoot}>
          <Save className="h-4 w-4 mr-1" /> Update root
        </Button>
      </div>

      <ProtoRootsSection nodeId={nodeId} rootDomain={rootDomain} onSaved={() => setRev((r) => r + 1)} />

      <TlsCertificatesSection row={row} rootDomain={rootDomain} rev={rev} />

    </Card>
  );
}

const PROTO_ROOT_ROWS: { proto: Proto; label: string }[] = [
  { proto: "vless",  label: "VLESS" },
  { proto: "vmess",  label: "VMess" },
  { proto: "trojan", label: "Trojan" },
  { proto: "ssh",    label: "SSH" },
];

function ProtoRootsSection({ nodeId, rootDomain, onSaved }: { nodeId: string; rootDomain: string; onSaved?: () => void }) {
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<Record<Proto, string>>(() => {
    const cur = getProtoRoots(nodeId);
    return {
      vless:  cur.vless  ?? "",
      vmess:  cur.vmess  ?? "",
      trojan: cur.trojan ?? "",
      ssh:    cur.ssh    ?? "",
    };
  });
  const setVal = (p: Proto, v: string) => setVals((s) => ({ ...s, [p]: v }));
  const setCount = (Object.values(vals).filter((v) => v.trim()).length);

  return (
    <div className="mt-4 rounded-xl border border-border/60 bg-background/30">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
      >
        <Globe className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="text-[11px] font-medium text-muted-foreground">
          Per-protocol root override
        </span>
        <Badge variant="outline" className="mono text-xs">{setCount} set</Badge>
        <span className="ml-auto text-xs text-muted-foreground">{open ? "hide" : "show"}</span>
      </button>
      {open && (
        <div className="grid gap-2 border-t border-border/50 p-3 sm:grid-cols-2">
          {PROTO_ROOT_ROWS.map(({ proto, label }) => (
            <div key={proto} className="space-y-1">
              <Label className="mono text-[10px] text-muted-foreground">
                {label}
              </Label>
              <div className="flex gap-1.5">
                <DomainCombobox
                  className="flex-1"
                  inputClassName="text-xs h-9"
                  placeholder={rootDomain || "fallback root domain"}
                  value={vals[proto]}
                  onChange={(v) => setVal(proto, v)}
                  options={nodeDomainOptions(nodeId, rootDomain, listTlsDomains(nodeId, rootDomain))}
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setProtoRoot(nodeId, proto, vals[proto]);
                    onSaved?.();
                    toast.success(`${label} root updated — re-issue TLS below`);
                  }}
                >
                  <Save className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TlsCertificatesSection({
  row, rootDomain, rev,
}: { row: NodeRow; rootDomain: string; rev: number }) {
  const domains = useMemo(() => {
    void rev;
    return listTlsDomains(row.id, rootDomain);
  }, [row.id, rootDomain, rev]);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState("");

  const issue = async () => {
    setBusy(true);
    setLog("");
    const res = await issueNodeCerts(row, domains);
    setBusy(false);
    setLog(res.log || res.detail);
    if (res.ok) toast.success(`Certificates issued · ${res.detail}`);
    else toast.error(res.detail || "Could not issue certificates");
  };

  return (
    <div className="mt-4 rounded-xl border border-border/60 bg-background/30 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-success" />
        <span className="text-[11px] font-medium text-muted-foreground">
          TLS served by this node
        </span>
        <Badge variant="outline" className="mono text-xs">{domains.length} SAN</Badge>
        <Button size="sm" variant="outline" className="ml-auto" onClick={issue} disabled={busy || !domains.length || !!row.isMaster}>
          <RefreshCw className={`h-3.5 w-3.5 mr-1 ${busy ? "animate-spin" : ""}`} />
          {busy ? "Issuing…" : "Issue / renew certs"}
        </Button>
      </div>
      {domains.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {domains.map((d) => (
            <Badge key={d} variant="secondary" className="mono text-xs">{d}</Badge>
          ))}
        </div>
      ) : (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <ShieldAlert className="h-3.5 w-3.5" /> Set a root VPN domain or per-protocol domain first.
        </p>
      )}
      {row.isMaster ? (
        <p className="mt-2 text-xs text-muted-foreground">The master panel manages its own certificate.</p>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          The node issues one Let&apos;s Encrypt SAN cert for all hosts above (http-01 via its nginx) and reloads Xray + ZIVPN, so any of these domains works for TLS.
        </p>
      )}
      {log ? (
        <pre className="mono mt-2 max-h-48 overflow-auto rounded-lg border border-border/50 bg-background/60 p-2 text-xs leading-relaxed whitespace-pre-wrap">{log}</pre>
      ) : null}
    </div>
  );
}
