import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Layers, RefreshCw, Server } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { syncNodeConfigsToAll } from "@/lib/config-sync";
import { syncFleetToAgent } from "@/lib/fleet-sub-sync";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { EmptyState } from "@/components/patterns/empty-state";
import { ProfileScopePicker } from "@/components/scope-pills";
import { NodeConfigsCard } from "@/components/node-configs-card";
import { GLOBAL_CONFIG_SCOPE } from "@/lib/node-configs";
import { useNodes } from "@/lib/nodes-store";
import { BuiltinConfigsCard } from "@/components/builtin-configs-card";

export const Route = createFileRoute("/_authed/configs")({
  validateSearch: (s: Record<string, unknown>): { node?: string; host?: string } => ({
    node: typeof s.node === "string" && s.node ? s.node : undefined,
    host: typeof s.host === "string" && /^[a-z0-9.-]{1,253}$/i.test(s.host) ? s.host : undefined,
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
  const { node, host } = Route.useSearch();
  const navigate = useNavigate({ from: "/configs" });
  const global = !node || node === GLOBAL_CONFIG_SCOPE;
  const row = nodes.find((n) => n.id === node || n.uuid === node ||
    (node === "admin" || node === "local-01") && n.isMaster) ?? nodes[0];
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    if (!row) return;
    if (!window.confirm(`Copy missing custom profiles from ${row.id} to other nodes?`)) return;
    setSyncing(true);
    const r = await syncNodeConfigsToAll(row, nodes);
    void syncFleetToAgent();
    setSyncing(false);
    toast.success(`Synced ${r.pushed} config copies from ${row.id}`, { important: true });
    if (r.skipped.length) toast.warning(`Could not copy ${r.skipped.join(", ")}. Check the destination’s VPN domain, managed keys, and port or name conflicts.`);
  };

  return (
    <PageBody className="space-y-6">
      <PageHeader
        icon={Layers}
        title="Connection profiles"
        actions={nodes.length > 0 ? (
          <>
            <ProfileScopePicker compact nodes={nodes} scope={global ? "" : row?.id ?? ""}
              onScope={(value) => void navigate({ search: { node: value || GLOBAL_CONFIG_SCOPE } })} />
            {row && !global && nodes.length > 1 && (
              <Button variant="outline" size="sm" className="h-9 gap-1.5" disabled={syncing} onClick={() => void sync()}>
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} /> Copy missing profiles
              </Button>
            )}
          </>
        ) : undefined}
      />
      {nodes.length === 0 && (
        <EmptyState
          icon={Server}
          title="No nodes yet"
          description="Add a node first to configure connection profiles for it."
        />
      )}

      {row && <NodeConfigsCard key={`custom:${global ? GLOBAL_CONFIG_SCOPE : row.id}:${host ?? ""}`} row={row} global={global}
        initialHost={!global ? host : undefined} onInitialHostUsed={() => void navigate({ search: { node: row.id }, replace: true })} />}
      {row && <BuiltinConfigsCard key={`builtin:${global ? GLOBAL_CONFIG_SCOPE : row.id}`} row={row} global={global} />}
    </PageBody>
  );
}
