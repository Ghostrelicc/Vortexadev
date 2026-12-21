import { Label } from "@/components/ui/label";
import { CountryFlag } from "@/components/ui/country-flag";
import { useNodes, cityLabel } from "@/lib/nodes-store";

/**
 * Node scope picker used by every account-creation flow.
 * Nodes are NEVER assigned automatically — the admin picks them here.
 */
export function MultiNodePicker({
  kind,
  value,
  onChange,
  eligibleIds,
}: {
  kind: "ssh" | "xray" | "zivpn";
  value: string[];
  eligibleIds?: string[];
  onChange: (ids: string[]) => void;
}) {
  // Assignment is a policy decision, not a reflection of an eventually
  // consistent service probe. Freshly installed nodes commonly have a
  // heartbeat before the browser has received their protocol/service
  // metadata. Hiding them here made it impossible to bind the account the
  // admin had just created for that node, and the panel then correctly
  // delivered zero users. The server still validates delivery and explicit
  // assignments override stale protocol metadata.
  // Live list: a dialog opened before the server list arrived used to stay
  // empty ("No enabled nodes") until it was closed and reopened.
  const nodes = useNodes().filter((n) => n.status !== "disabled" && (!eligibleIds || eligibleIds.includes(n.id)));

  const toggle = (id: string, on: boolean) => {
    const set = new Set(value);
    if (on) set.add(id); else set.delete(id);
    onChange(Array.from(set));
  };

  const allOn = nodes.length > 0 && nodes.every((n) => value.includes(n.id));

  return (
    <div className="md:col-span-2 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label>
          Nodes
          <span className="ml-2 text-[10px] font-medium text-muted-foreground">
            Required — pick the nodes this user is assigned to
          </span>
        </Label>
        {nodes.length > 0 && (
          <button
            type="button"
            onClick={() => onChange(allOn ? [] : nodes.map((n) => n.id))}
            className="shrink-0 rounded border border-border/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground hover:border-primary/50 hover:text-primary"
          >
            {allOn ? "Clear all" : "Select all nodes"}
          </button>
        )}
      </div>

      {nodes.length === 0 ? (
        <p className="text-xs text-warning">
          No enabled nodes are available. Add or enable a node first.
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 rounded-md border border-border/60 bg-background/40 p-2">
          {nodes.map((n) => {
            const on = value.includes(n.id);
            return (
              <label
                key={n.id}
                className={`flex items-center gap-2 rounded px-2 py-1.5 text-xs cursor-pointer border ${
                  on ? "border-primary/60 bg-primary/10" : "border-transparent hover:bg-muted/40"
                }`}
              >
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5"
                  checked={on}
                  onChange={(e) => toggle(n.id, e.target.checked)}
                />
                <span className="mono flex items-center gap-1.5">
                  <CountryFlag code={n.country} className="h-3 rounded-[1px]" /> {n.id}
                </span>
                <span className="text-muted-foreground truncate">— {n.tag || cityLabel(n.city, n.seq)}</span>
              </label>
            );
          })}
        </div>
      )}
      <p className={`text-xs ${value.length === 0 ? "text-warning" : "text-muted-foreground"}`}>
        {value.length === 0
          ? "Select at least one node."
          : `Assigned to ${value.length} node${value.length === 1 ? "" : "s"}.`}
      </p>
    </div>
  );
}
