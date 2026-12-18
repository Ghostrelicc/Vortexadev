import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Layers, RefreshCw, Server } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { syncNodeConfigsToAll } from "@/lib/config-sync";
import { syncFleetToAgent } from "@/lib/fleet-sub-sync";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { SectionCard } from "@/components/patterns/section-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NodeConfigsCard } from "@/components/node-configs-card";
import { GLOBAL_CONFIG_SCOPE } from "@/lib/node-configs";
import { useNodes } from "@/lib/nodes-store";
import { BuiltinConfigsCard } from "@/components/builtin-configs-card";

export const Route = createFileRoute("/_authed/configs")({
  validateSearch: (s: Record<string, unknown>): { node?: string } => ({
    node: typeof s.node === "string" && s.node ? s.node : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Configs — VPN panel" },
      { name: "description", content: "Create and manage named configs for each node." },
      { property: "og:title", content: "Configs — VPN panel" },
      { property: "og:description", content: "Create and manage named configs for each node." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ConfigsPage,
});

function ConfigsPage() {
  const nodes = useNodes();
  const { node } = Route.useSearch();
  const navigate = useNavigate({ from: "/configs" });
  const global = node === GLOBAL_CONFIG_SCOPE;
  const row = nodes.find((n) => n.id === node) ?? nodes[0];
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    if (!row) return;
    if (!window.confirm(`Copy missing custom profiles from ${row.id} to other nodes?`)) return;
    setSyncing(true);
    const r = await syncNodeConfigsToAll(row, nodes);
    void syncFleetToAgent();
    setSyncing(false);
    toast.success(`Synced ${r.pushed} config copies from ${row.id}`);
    if (r.skipped.length) toast.warning(`Skipped (name or port conflict): ${r.skipped.join(", ")}`);
  };

  return (
    <PageBody className="space-y-6">
      <PageHeader icon={Layers} title="Configs" />
      <SectionCard icon={Server} title="Profile scope">
        {nodes.length === 0 ? (
          <p className="text-sm text-muted-foreground">No nodes yet. Add a node first.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
          <Select value={global ? GLOBAL_CONFIG_SCOPE : row?.id ?? ""} onValueChange={(v) => void navigate({ search: { node: v } })}>
            <SelectTrigger aria-label="Profile scope" className="max-w-md">
              <SelectValue placeholder="Select a node" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={GLOBAL_CONFIG_SCOPE}>Global profiles</SelectItem>
              {nodes.map((n) => (
                <SelectItem key={n.id} value={n.id}>
                  {n.id}
                  {n.vpnDomain ? ` · ${n.vpnDomain}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {row && !global && nodes.length > 1 && (
            <Button variant="outline" size="sm" className="gap-1" disabled={syncing} onClick={() => void sync()}>
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} /> Copy missing profiles
            </Button>
          )}
          {global && <p className="w-full text-sm text-muted-foreground">Assign a global profile once to make it available on the account’s selected nodes.</p>}
          </div>
        )}
      </SectionCard>

      {row && <BuiltinConfigsCard key={global ? GLOBAL_CONFIG_SCOPE : row.id} row={row} global={global} />}
      {row && <NodeConfigsCard key={global ? GLOBAL_CONFIG_SCOPE : row.id} row={row} global={global} />}
    </PageBody>
  );
}
