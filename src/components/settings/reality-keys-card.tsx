import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/patterns/section-card";

type RealityInfo = {
  rev: string; publicKey: string; shortId: string; serverName: string; fingerprint: string; updatedAt: number;
  extraShortIds?: string[]; extraServerNames?: string[]; dest?: string; xver?: number; spiderX?: string; maxTimeDiff?: number;
  dests?: RealityDestRow[]; forwardToDest?: boolean;
};
type RealityDestRow = { port: 443 | 80; dest: string; serverNames: string[] };
type DestForm = { port: 443 | 80; dest: string; names: string };

const splitList = (v: string) => v.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
const randomSid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");

function RealitySub({ title, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 border-t border-border pt-5">
      <div>
        <h4 className="text-sm font-medium">{title}</h4>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </section>
  );
}

export function RealityKeysCard() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["panel-reality"],
    queryFn: async () => {
      const r = await fetch("/api/panel/reality", { credentials: "include" });
      const j = (await r.json()) as { ok?: boolean; keys?: RealityInfo; error?: string };
      if (!j.ok || !j.keys) throw new Error(j.error || "Could not load REALITY keys");
      return j.keys;
    },
  });
  const empty = { shortId: "", serverName: "", fingerprint: "chrome", extraShortIds: "", extraServerNames: "", dest: "", xver: "0", spiderX: "", maxTimeDiff: "0" };
  const [form, setForm] = useState(empty);
  const [dests, setDests] = useState<DestForm[]>([]);
  const [forward, setForward] = useState(false);
  useEffect(() => {
    if (data) {
      setDests((data.dests ?? []).map((d) => ({ port: d.port, dest: d.dest, names: d.serverNames.join(", ") })));
      setForward(data.forwardToDest === true);
    }
    if (data) setForm({
      shortId: data.shortId, serverName: data.serverName, fingerprint: data.fingerprint,
      extraShortIds: (data.extraShortIds ?? []).join(", "), extraServerNames: (data.extraServerNames ?? []).join(", "),
      dest: data.dest ?? "", xver: String(data.xver ?? 0), spiderX: data.spiderX ?? "", maxTimeDiff: String(data.maxTimeDiff ?? 0),
    });
  }, [data]);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const save = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      const r = await fetch("/api/panel/reality", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await r.json()) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error || "Save failed");
    },
    onSuccess: () => {
      toast.success("Sent to all nodes. Each node applies it on its next check-in.", { important: true });
      void qc.invalidateQueries({ queryKey: ["panel-reality"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const submit = () => save.mutate({
    shortId: form.shortId, serverName: form.serverName, fingerprint: form.fingerprint,
    extraShortIds: splitList(form.extraShortIds), extraServerNames: splitList(form.extraServerNames),
    dest: form.dest, xver: Number(form.xver) || 0, spiderX: form.spiderX, maxTimeDiff: Number(form.maxTimeDiff) || 0,
    dests: dests.filter((d) => d.dest.trim()).map((d) => ({ port: d.port, dest: d.dest.trim(), serverNames: splitList(d.names) })),
    forwardToDest: forward,
    push: true,
  });
  return (
    <SectionCard title="REALITY" subtitle="Keys are managed on each node.">
      {data ? (
        <>
          <RealitySub title="Keys" hint="Short IDs must be the full 16 hex characters. Short or blank IDs are refused.">
            <div className="space-y-1.5">
              <Label>Main short ID (16 hex characters)</Label>
              <div className="flex gap-1.5">
                <Input className="mono" maxLength={16} value={form.shortId} onChange={set("shortId")} />
                <Button type="button" size="sm" variant="outline" onClick={() => setForm({ ...form, shortId: randomSid() })}><RefreshCw className="h-3.5 w-3.5" /></Button>
              </div>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label>Extra short IDs (comma separated)</Label>
              <div className="flex gap-1.5">
                <Input className="mono" value={form.extraShortIds} placeholder="optional" onChange={set("extraShortIds")} />
                <Button type="button" size="sm" variant="outline" onClick={() => setForm({ ...form, extraShortIds: [...splitList(form.extraShortIds), randomSid()].join(", ") })}>Add</Button>
              </div>
            </div>
          </RealitySub>

          <div className="flex items-center justify-between gap-2">
            <span className="text-caption text-muted-foreground">Updated {new Date(data.updatedAt).toLocaleString()}</span>
            <Button size="sm" disabled={save.isPending} onClick={submit}>{save.isPending ? "Pushing…" : "Save settings & push to all nodes"}</Button>
          </div>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">{isLoading ? "Loading…" : "REALITY keys unavailable."}</p>
      )}
    </SectionCard>
  );
}
