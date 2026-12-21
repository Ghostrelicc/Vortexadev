import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { useNodes } from "@/lib/nodes-store";
import { configLabel, matchesConfigTransport, type NodeConfig } from "@/lib/node-configs";
import { listNodeConfigs, useNodeConfigsVersion } from "@/lib/node-configs-store";

export function NodeConfigPicker({
  nodeIds,
  protocols,
  transports,
  value,
  onChange,
}: {
  nodeIds: string[];
  protocols: string[];
  transports: Partial<Record<string, readonly string[] | string>>;
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  useNodeConfigsVersion();
  const nodes = useNodes().filter((n) => n.status !== "disabled" && nodeIds.some(
    (id) => id.toLowerCase() === n.id.toLowerCase() || id.toLowerCase() === n.uuid?.toLowerCase(),
  ));
  const groups = nodes
    .map((n) => ({
      node: n,
      rows: listNodeConfigs(n.id, n.uuid).filter((c) =>
        protocols.includes(c.protocol) && matchesConfigTransport(c, transports[c.protocol]),
      ),
    }))
    .filter((g) => g.rows.length);
  const signature = ({
    id, groupId, nodeId: _nodeId, createdAt: _createdAt, updatedAt: _updatedAt,
    fleetGlobal: _fleetGlobal, localOverrides: _localOverrides, localTransportOverrides: _transportOverrides, ...settings
  }: NodeConfig) => JSON.stringify([groupId || id, settings]);
  const first = groups[0]?.rows.map(signature).sort().join("\n");
  const shared = groups.length > 1 && groups.length === nodes.length &&
    groups.every(({ rows }) => rows.map(signature).sort().join("\n") === first);
  const unavailable = value.filter((id) => !groups.some(({ rows }) => rows.some((row) => row.id === id)));
  const toggle = (ids: string[], on: boolean) =>
    onChange(on ? [...new Set([...value, ...ids])] : value.filter((id) => !ids.includes(id)));
  const row = (c: NodeConfig, ids: string[]) => (
    <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/30">
      <Checkbox checked={ids.every((id) => value.includes(id)) ? true : ids.some((id) => value.includes(id)) ? "indeterminate" : false}
        disabled={!c.enabled} onCheckedChange={(checked) => toggle(ids, checked === true)} />
      <span className="min-w-0 flex-1 truncate text-sm">{configLabel(c)}</span>
      <span className="font-mono text-xs text-muted-foreground">:{c.port}</span>
      {!c.enabled && <Badge variant="outline">Disabled</Badge>}
    </label>
  );

  return (
    <div className="space-y-3 rounded-lg border border-border/60 p-3">
      <div>
        <div className="text-sm font-semibold">Custom inbound profiles</div>
        <p className="text-xs text-muted-foreground">Available profiles match the selected nodes, protocol, and transport.</p>
      </div>
      {!groups.length && <p className="rounded-md bg-muted/20 px-3 py-2 text-xs text-muted-foreground">No custom inbound profiles match this selection.</p>}
      {unavailable.length > 0 && (
        <button type="button" className="text-xs text-muted-foreground underline underline-offset-4" onClick={() => onChange(value.filter((id) => !unavailable.includes(id)))}>
          Remove {unavailable.length} {unavailable.length === 1 ? "selection" : "selections"} outside the current filters
        </button>
      )}
      {shared ? groups[0].rows.map((config) => row(config, groups.flatMap(({ rows }) =>
        rows.filter((candidate) => signature(candidate) === signature(config)).map((candidate) => candidate.id)))) : groups.map(({ node, rows }) => (
        <div key={node.id} className="space-y-1.5 border-t border-border/60 pt-2 first:border-t-0 first:pt-0">
          {nodes.length > 1 && <div className="text-xs font-medium text-muted-foreground">{node.id}{node.vpnDomain ? ` · ${node.vpnDomain}` : ""}</div>}
          {rows.map((c) => row(c, [c.id]))}
        </div>
      ))}
    </div>
  );
}
