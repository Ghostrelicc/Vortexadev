import { useEffect, useState } from "react";
import { MapPin, Plus } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { toast } from "@/lib/toast";
import { SectionCard } from "@/components/patterns/section-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  listRegions, saveRegion, regionId, regionForNode, type Region,
} from "@/lib/regions-store";

const NONE = "__none__";

/** Assign this server to a region group (shown on the Infrastructure map). */
export function NodeRegionCard({ nodeId }: { nodeId: string }) {
  const [regions, setRegions] = useState<Region[]>([]);
  const [current, setCurrent] = useState<string>(NONE);
  const [newName, setNewName] = useState("");

  const reload = () => {
    setRegions(listRegions());
    setCurrent(regionForNode(nodeId)?.id ?? NONE);
  };
  useEffect(reload, [nodeId]);

  const assign = (targetId: string) => {
    for (const r of listRegions()) {
      const has = r.nodeIds.includes(nodeId);
      const want = r.id === targetId;
      if (has && !want) saveRegion({ ...r, nodeIds: r.nodeIds.filter((n) => n !== nodeId) });
      if (!has && want) saveRegion({ ...r, nodeIds: [...r.nodeIds, nodeId] });
    }
    reload();
    const name = listRegions().find((r) => r.id === targetId)?.name;
    toast.success(name ? `Server added to ${name}` : "Server removed from its region", { important: true });
  };

  const create = () => {
    const name = newName.trim();
    if (!name) return;
    const id = regionId(name);
    if (!listRegions().some((r) => r.id === id)) {
      saveRegion({ id, name, nodeIds: [], priceMultiplier: 1, createdAt: Date.now() });
    }
    setNewName("");
    assign(id);
  };

  return (
    <SectionCard
      icon={MapPin}
      title="Region"
      meta={<Button asChild size="sm" variant="outline"><Link to="/infrastructure">Open map</Link></Button>}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Select value={current} onValueChange={(v) => assign(v === NONE ? "" : v)}>
          <SelectTrigger aria-label="Region"><SelectValue placeholder="No region" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>No region</SelectItem>
            {regions.map((r) => (
              <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex gap-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") create(); }}
            placeholder="New region, e.g. Asia"
            aria-label="New region name"
          />
          <Button size="sm" onClick={create} disabled={!newName.trim()}>
            <Plus className="mr-1 h-3.5 w-3.5" /> Add
          </Button>
        </div>
      </div>
    </SectionCard>
  );
}
