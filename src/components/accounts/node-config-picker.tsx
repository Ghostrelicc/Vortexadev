import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { listNodes } from "@/lib/nodes-store";
import { configLabel } from "@/lib/node-configs";
import { listNodeConfigs, useNodeConfigsVersion } from "@/lib/node-configs-store";

export function NodeConfigPicker({
  nodeIds,
  protocols,
  value,
  onChange,
}: {
  nodeIds: string[];
  protocols: string[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  useNodeConfigsVersion();
  const nodes = listNodes().filter((n) => nodeIds.includes(n.id));
  const groups = nodes
    .map((n) => ({
      node: n,
      rows: listNodeConfigs(n.id).filter((c) => protocols.includes(c.protocol)),
    }))
    .filter((g) => g.rows.length);
  if (!groups.length) return null;
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...new Set([...value, id])] : value.filter((x) => x !== id));

  return (
    <div className="space-y-3 rounded-lg border border-border/60 p-3">
      <div>
        <div className="text-sm font-semibold">Custom configs</div>
        <p className="text-xs text-muted-foreground">Pick the named configs this account gets. Each one is a separate subscription entry.</p>
      </div>
      {groups.map(({ node, rows }) => (
        <div key={node.id} className="space-y-1.5 border-t border-border/60 pt-2 first:border-t-0 first:pt-0">
          <div className="text-xs font-medium text-muted-foreground">{node.id}{node.vpnDomain ? ` · ${node.vpnDomain}` : ""}</div>
          {rows.map((c) => (
            <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/30">
              <Checkbox
                checked={value.includes(c.id)}
                disabled={!c.enabled}
                onCheckedChange={(v) => toggle(c.id, v === true)}
              />
              <span className="min-w-0 flex-1 truncate text-sm">{configLabel(c)}</span>
              <span className="font-mono text-xs text-muted-foreground">:{c.port}</span>
              {!c.enabled && <Badge variant="outline">Disabled</Badge>}
            </label>
          ))}
        </div>
      ))}
    </div>
  );
}
