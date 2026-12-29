import { CountryFlag } from "@/components/ui/country-flag";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Globe2, Network, Save, Trash2, Layers, RotateCcw } from "lucide-react";
import { toast } from "@/lib/toast";
import { XRAY_TRANSPORT_LABELS } from "@/lib/api";
import { listNodes, flagFor, countryName, type NodeRow } from "@/lib/nodes-store";
import { ScopeSelector } from "@/components/scope-pills";
import {
  ADDR_PROTOCOLS,
  ADDR_TRANSPORTS,
  ADDR_XHTTP_MODES,
  getAddressProfile,
  upsertAddressProfile,
  deleteAddressProfile,
  getNodeOverride,
  setNodeOverride,
  clearNodeOverride,
  type AddrProtocol,
  type AddrTransport,
  type AddrXhttpMode,
} from "@/lib/address-profiles-store";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { SectionCard } from "@/components/patterns/section-card";
import { DomainCombobox } from "@/components/domain-combobox";
import { nodeDomainOptions } from "@/lib/node-host-entries-store";
import { listTlsDomains } from "@/lib/node-proto-roots-store";

export const Route = createFileRoute("/_authed/addresses")({
  head: () => ({
    meta: [
      { title: "Addresses — ReignovaX VPN" },
      {
        name: "description",
        content:
          "Set connection addresses per protocol and transport, fleet-wide in global scope or scoped to a single node.",
      },
      { property: "og:title", content: "Addresses — ReignovaX VPN" },
      {
        property: "og:description",
        content:
          "Set connection addresses per protocol and transport, fleet-wide in global scope or scoped to a single node.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AddressesPage,
});

const SCOPE_KEY = "grvpn.addresses.scope";
function readScope(): string {
  try {
    return localStorage.getItem(SCOPE_KEY) || "";
  } catch {
    return "";
  }
}
function writeScope(v: string) {
  try {
    localStorage.setItem(SCOPE_KEY, v);
  } catch {
    /* quota */
  }
}

function nodeFallback(n: NodeRow): string {
  return n.vpnDomain || n.ip || "";
}

function transportLabel(t: AddrTransport): string {
  return XRAY_TRANSPORT_LABELS[t as keyof typeof XRAY_TRANSPORT_LABELS] ?? t;
}

function comboLabel(p: AddrProtocol, t: AddrTransport, mode?: AddrXhttpMode): string {
  return `${p.toUpperCase()} · ${transportLabel(t)}${t === "xhttp" ? ` · ${mode || "auto"}` : ""}`;
}

const slotsForTransport = (t: AddrTransport): Array<AddrXhttpMode | undefined> =>
  t === "xhttp" ? ADDR_XHTTP_MODES : [undefined];

function nodeHasOverrides(nodeId: string): boolean {
  return ADDR_PROTOCOLS.some((p) =>
    ADDR_TRANSPORTS.some((t) =>
      slotsForTransport(t).some((m) => !!getNodeOverride(nodeId, p, t, m).host),
    ),
  );
}

function AddressesPage() {
  const nodes = useMemo(() => listNodes(), []);
  const [scope, setScope] = useState<string>(() => readScope());
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);

  useEffect(() => {
    writeScope(scope);
  }, [scope]);
  useEffect(() => {
    if (scope && !nodes.find((n) => n.id === scope)) setScope("");
  }, [scope, nodes]);

  const node = nodes.find((n) => n.id === scope) || null;
  const [sel, setSel] = useState<readonly [AddrProtocol, AddrTransport, AddrXhttpMode?] | null>(
    null,
  );

  return (
    <PageBody>
      <PageHeader icon={Network} title="Addresses" />

      <section className="space-y-4 border-b border-border pb-5">
        <div className="mt-0">
          <ScopeSelector
            nodes={nodes}
            scope={scope}
            onScope={(v) => setScope(v)}
            hasOverride={nodeHasOverrides}
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {node ? (
            <>
              <Badge variant="outline" className="gap-1">
                <span>
                  <CountryFlag code={node.country} />
                </span>{" "}
                {node.tag || node.id}
              </Badge>
              <span>
                Editing {countryName(node.country) || node.country} only — blank fields fall back to
                the global address, then to{" "}
                <span className="font-mono">{nodeFallback(node) || "the node domain"}</span>.
              </span>
            </>
          ) : (
            <>
              <Badge variant="outline" className="gap-1">
                <Globe2 className="h-3 w-3" /> all nodes
              </Badge>
              <span>Every change here is applied to all nodes that run the slot.</span>
            </>
          )}
        </div>
      </section>

      <div className="space-y-5" data-version={version}>
        {ADDR_PROTOCOLS.map((p) => (
          <ProtocolCard
            key={p}
            protocol={p}
            node={node}
            nodes={nodes}
            sel={sel}
            onSel={setSel}
            version={version}
            onChange={bump}
          />
        ))}
      </div>
    </PageBody>
  );
}

function ProtocolCard({
  protocol,
  node,
  nodes,
  sel,
  onSel,
  version,
  onChange,
}: {
  protocol: AddrProtocol;
  node: NodeRow | null;
  nodes: NodeRow[];
  sel: readonly [AddrProtocol, AddrTransport, AddrXhttpMode?] | null;
  onSel: (v: readonly [AddrProtocol, AddrTransport, AddrXhttpMode?] | null) => void;
  version: number;
  onChange: () => void;
}) {
  const [bulk, setBulk] = useState("");

  const applyAll = () => {
    const v = bulk.trim();
    for (const t of ADDR_TRANSPORTS)
      for (const mode of slotsForTransport(t)) {
        if (node) {
          if (v) setNodeOverride(node.id, protocol, t, { host: v }, mode);
          else clearNodeOverride(node.id, protocol, t, mode);
        } else {
          if (v) upsertAddressProfile(protocol, t, { host: v }, mode);
          else deleteAddressProfile(protocol, t, mode);
        }
      }
    toast.success(
      v
        ? `${protocol.toUpperCase()} → ${v} on ${node ? node.tag || node.id : "all nodes"}`
        : `${protocol.toUpperCase()} addresses cleared`,
      { important: true },
    );
    setBulk("");
    onChange();
  };

  const clearNodeOverridesForProtocol = () => {
    if (
      !window.confirm(
        `Remove every per-node ${protocol.toUpperCase()} override? The global address will apply fleet-wide.`,
      )
    )
      return;
    for (const n of nodes)
      for (const t of ADDR_TRANSPORTS)
        for (const mode of slotsForTransport(t)) clearNodeOverride(n.id, protocol, t, mode);
    toast.success(
      `${protocol.toUpperCase()} per-node overrides cleared — global now wins everywhere`,
      { important: true },
    );
    onChange();
  };

  const slots = ADDR_TRANSPORTS.flatMap((t) => slotsForTransport(t).map((mode) => ({ t, mode })));
  const setCount = slots.filter(({ t, mode }) => {
    const g = getAddressProfile(protocol, t, mode).host ?? "";
    const o = node ? (getNodeOverride(node.id, protocol, t, mode).host ?? "") : "";
    return !!(node ? o || g : g);
  }).length;

  return (
    <SectionCard
      icon={Layers}
      title={protocol.toUpperCase()}
      subtitle={
        <span className="text-xs text-muted-foreground">
          {setCount} of {slots.length} transports have a custom address ·{" "}
          {node ? `${flagFor(node.country)} ${node.tag || node.id}` : "all nodes"}
        </span>
      }
      meta={
        !node ? (
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1"
            onClick={clearNodeOverridesForProtocol}
            title="Remove every per-node override so the global address applies fleet-wide"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Force global
          </Button>
        ) : null
      }
    >
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3 sm:flex-row sm:items-center">
        <span className="shrink-0 text-xs font-medium text-muted-foreground">
          Set every transport
        </span>
        <DomainCombobox
          value={bulk}
          onChange={setBulk}
          options={(node ? [node] : nodes).flatMap((n) =>
            nodeDomainOptions(n.id, n.vpnDomain || "", listTlsDomains(n.id, n.vpnDomain || "")),
          )}
          placeholder={`Address for every ${protocol.toUpperCase()} transport…`}
          className="w-full sm:flex-1"
          inputClassName="h-8 text-xs"
        />
        <Button size="sm" className="h-8 shrink-0 gap-1" onClick={applyAll} disabled={!bulk.trim()}>
          <Save className="h-3.5 w-3.5" /> Apply to all
        </Button>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {slots.map(({ t, mode }) => {
          const globalHost = getAddressProfile(protocol, t, mode).host ?? "";
          const overrideHost = node ? (getNodeOverride(node.id, protocol, t, mode).host ?? "") : "";
          const host = node ? overrideHost || globalHost : globalHost;
          const active = sel?.[0] === protocol && sel?.[1] === t && sel?.[2] === mode;
          return (
            <button
              key={`${protocol}-${t}-${mode || "default"}`}
              type="button"
              aria-pressed={active}
              onClick={() => onSel(active ? null : [protocol, t, mode])}
              className={`flex min-w-0 flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                active
                  ? "border-primary bg-primary/10"
                  : host
                    ? "border-primary/40 bg-card hover:bg-muted/40"
                    : "border-border bg-card hover:bg-muted/40"
              }`}
            >
              <span className="flex w-full items-center gap-2">
                <span className="text-sm font-medium">{transportLabel(t)}</span>
                {mode ? (
                  <Badge variant="outline" className="font-mono text-micro">
                    {mode}
                  </Badge>
                ) : null}
                {node && overrideHost ? (
                  <Badge
                    variant="outline"
                    className="ml-auto border-warning/50 text-micro text-warning"
                  >
                    override
                  </Badge>
                ) : null}
              </span>
              <span
                className={`w-full truncate font-mono text-xs ${host ? "text-foreground" : "text-muted-foreground"}`}
              >
                {host || (node ? nodeFallback(node) || "node domain" : "node domain (default)")}
              </span>
            </button>
          );
        })}
      </div>

      {sel && sel[0] === protocol && (
        <SlotEditor
          key={`${sel[0]}-${sel[1]}-${sel[2] || "default"}-${node?.id ?? "global"}-${version}`}
          protocol={sel[0]}
          transport={sel[1]}
          xhttpMode={sel[2]}
          node={node}
          onChange={onChange}
        />
      )}
    </SectionCard>
  );
}

function SlotEditor({
  protocol,
  transport,
  xhttpMode,
  node,
  onChange,
}: {
  protocol: AddrProtocol;
  transport: AddrTransport;
  xhttpMode?: AddrXhttpMode;
  node: NodeRow | null;
  onChange: () => void;
}) {
  const current = node
    ? getNodeOverride(node.id, protocol, transport, xhttpMode)
    : getAddressProfile(protocol, transport, xhttpMode);
  const globalHost = getAddressProfile(protocol, transport, xhttpMode).host ?? "";

  const [host, setHost] = useState(current.host ?? "");
  const dirty = host.trim() !== (current.host ?? "");

  const save = () => {
    const fields = { host: host.trim() || undefined };
    const empty = !fields.host;
    if (node) {
      if (empty) clearNodeOverride(node.id, protocol, transport, xhttpMode);
      else setNodeOverride(node.id, protocol, transport, fields, xhttpMode);
      toast.success(
        empty
          ? `${comboLabel(protocol, transport, xhttpMode)} override removed`
          : `${comboLabel(protocol, transport, xhttpMode)} → ${fields.host || globalHost || "inherited"} on ${node.tag || node.id}`,
        { important: true },
      );
    } else {
      if (empty) deleteAddressProfile(protocol, transport, xhttpMode);
      else upsertAddressProfile(protocol, transport, fields, xhttpMode);
      toast.success(
        empty
          ? `${comboLabel(protocol, transport, xhttpMode)} cleared on all nodes`
          : `${comboLabel(protocol, transport, xhttpMode)} → ${fields.host} on all nodes`,
        { important: true },
      );
    }
    onChange();
  };

  const clear = () => {
    if (node) clearNodeOverride(node.id, protocol, transport, xhttpMode);
    else deleteAddressProfile(protocol, transport, xhttpMode);
    setHost("");
    toast.success("Cleared", { important: true });
    onChange();
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/60 bg-muted/10 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge className="gap-1">{comboLabel(protocol, transport, xhttpMode)}</Badge>
        <span className="text-xs text-muted-foreground">
          {node
            ? `Applies to ${node.tag || node.id} only${globalHost ? ` — global is ${globalHost}` : ""}`
            : "Applies to every node unless that node has an override"}
        </span>
      </div>

      <div className="max-w-2xl">
        <Field label="Dial address">
          <Input
            value={host}
            onChange={(e) => setHost(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && dirty) save();
            }}
            placeholder={
              node ? globalHost || nodeFallback(node) || "de.example.com" : "ws.example.com"
            }
            className="h-8 font-mono text-xs"
          />
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" className="h-8 gap-1" disabled={!dirty} onClick={save}>
          <Save className="h-3.5 w-3.5" /> Save {node ? "for this node" : "for all nodes"}
        </Button>
        <Button size="sm" variant="ghost" className="h-8 gap-1 text-destructive" onClick={clear}>
          <Trash2 className="h-3.5 w-3.5" /> {node ? "Remove override" : "Clear global"}
        </Button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="space-y-1">
      <span className="text-caption font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
