import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProfileScopePicker } from "@/components/scope-pills";
import { exportNodeCert, issueNodeCerts, liveStatus, useNodes, type NodeRow } from "@/lib/nodes-store";
import { listTlsDomains } from "@/lib/node-proto-roots-store";
import { req } from "@/lib/api";

const hostName = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;

export function ProfileCertificate({ node, global, hostname, onUse }: {
  node: NodeRow; global: boolean; hostname: string; onUse: (hostname: string) => void;
}) {
  const nodes = useNodes();
  const [nodeId, setNodeId] = useState("");
  const [open, setOpen] = useState(false);
  const selected = global ? nodes.find((entry) => entry.id === nodeId) : node;
  const [draft, setDraft] = useState<string | null>(null);
  const name = (draft ?? (global ? selected?.vpnDomain || "" : hostname || selected?.vpnDomain || "")).trim().toLowerCase();
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; detail: string; name: string; nodeId: string } | null>(null);
  const current = outcome?.nodeId === selected?.id && outcome?.name === name ? outcome : null;
  const local = selected?.isMaster || selected?.id === "local-01";
  const inventory = useQuery({
    queryKey: ["profile-certificate", selected?.id],
    enabled: open && !!selected && !local && liveStatus(selected) === "online",
    queryFn: async () => (await exportNodeCert(selected!)).domains ?? [],
    staleTime: 60_000,
    retry: false,
  });
  const installed = (inventory.data ?? []).map((domain) => domain.toLowerCase()).filter((domain) => hostName.test(domain));
  const valid = hostName.test(name);
  const issue = async () => {
    if (!selected || !valid || pending) return;
    setPending(true);
    setOutcome(null);
    try {
      if (local && name !== selected.vpnDomain?.toLowerCase()) {
        throw new Error("Use the local node’s configured VPN domain for certificate renewal.");
      }
      if (local) {
        const result = await req<{ ok: boolean; message?: string }>("/settings/vpn/cert", { method: "POST" });
        setOutcome({ ok: result.ok, detail: result.message || "Certificate request finished.", name, nodeId: selected.id });
      } else {
        const result = await issueNodeCerts(selected, [...listTlsDomains(selected.id, selected.vpnDomain || ""), name]);
        const covered = result.ok && result.issued.includes(name);
        setOutcome({ ok: covered, detail: covered ? "Certificate ready on this node." : result.ok ? "The node did not confirm this hostname." : result.detail, name, nodeId: selected.id });
        if (covered) void inventory.refetch();
      }
    } catch (error) {
      setOutcome({ ok: false, detail: error instanceof Error ? error.message : "Certificate request failed", name, nodeId: selected.id });
    } finally {
      setPending(false);
    }
  };
  return <details className="rounded-lg border bg-background/55 p-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-medium">TLS certificate</summary>
    <div className="mt-3 space-y-3">
      <p className="text-xs text-muted-foreground">
        {global ? "Each node uses its own certificate. Select a node to issue or renew its certificate here." :
          "Issue or renew the node certificate here. Other profiles on this node can use the same certificate."}
      </p>
      {global && <ProfileScopePicker nodes={nodes.filter((entry) => entry.status !== "disabled")} scope={nodeId} includeGlobal={false}
        onScope={(id) => { setNodeId(id); setDraft(null); }} />}
      {selected && <div className="flex flex-wrap gap-2">
        <Input aria-label="Certificate hostname" placeholder="vpn.example.com" className="min-w-44 flex-1" value={name}
          disabled={pending} onChange={(event) => setDraft(event.target.value)} />
        <Button type="button" variant="outline" disabled={!valid || pending || (!local && liveStatus(selected) !== "online")}
          onClick={() => void issue()}><ShieldCheck className="size-4" />{pending ? "Issuing…" : "Issue or renew"}</Button>
      </div>}
      {!!installed.length && <div className="space-y-1.5">
        <p className="text-xs text-muted-foreground">Covered by the installed certificate</p>
        <div className="flex flex-wrap gap-1.5">
          {installed.map((domain) => <Button type="button" key={domain} size="sm" variant="outline"
            className="h-auto max-w-full whitespace-normal break-all px-2 py-1 text-xs" disabled={pending}
            onClick={() => { setDraft(domain); if (!global) onUse(domain); }}>{domain}</Button>)}
        </div>
      </div>}
      {current && <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className={current.ok ? "text-xs text-success" : "text-xs text-destructive"}>{current.detail}</p>
        {current.ok && !global && <Button type="button" size="sm" variant="ghost" onClick={() => onUse(name)}>Use hostname</Button>}
      </div>}
    </div>
  </details>;
}
