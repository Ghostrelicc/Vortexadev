import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, Radio } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { SectionCard } from "@/components/patterns/section-card";
import { req } from "@/lib/api";
import { useNodes } from "@/lib/nodes-store";

export function ZivpnObfsCard() {
  const nodes = useNodes();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<string>();
  const [show, setShow] = useState(false);
  const settings = useQuery({
    queryKey: ["protocols", "zivpn"],
    queryFn: () => req<{ obfs: string; managed: boolean }>("/routing/zivpn"),
  });
  const facts = useQuery({
    queryKey: ["reality-nodes"],
    queryFn: () => req<Record<string, { zivpn?: { port?: number; ready?: boolean }; directAddress?: string }>>("/reality/nodes"),
    refetchInterval: 30_000,
  });
  const value = draft ?? settings.data?.obfs ?? "";
  const save = useMutation({
    mutationFn: () => req("/routing/zivpn", { method: "PATCH", body: JSON.stringify({ obfs: value }) }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["protocols", "zivpn"] });
      setDraft(undefined);
      toast.success("Saved for the fleet. Nodes store it at their next check-in.", { important: true });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const reported = nodes.filter((node) => node.protocols.includes("zivpn") || (facts.data?.[node.uuid] ?? facts.data?.[node.id])?.zivpn);
  return <>
    <SectionCard icon={Radio} title="ZiVPN UDP settings">
      <div className="flex flex-wrap items-center gap-2">
        <Input className="min-w-48 flex-1 font-mono" aria-label="Fleet OBFS password" type={show ? "text" : "password"}
          value={value} onChange={(e) => setDraft(e.target.value)} maxLength={128}
          placeholder={settings.data?.managed === false ? "Using each node’s existing password" : "Fleet OBFS password"} />
        <Button size="icon" variant="outline" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}>
          {show ? <EyeOff /> : <Eye />}
        </Button>
        <Button onClick={() => {
          if (window.confirm("Save this OBFS value for the fleet? The ZiVPN app still connects with its built-in obfs (hu``hqb`c), which the bundled server always uses.")) save.mutate();
        }} disabled={save.isPending || !settings.isSuccess || draft === undefined || !/^[\x21-\x7e]{1,128}$/.test(value)}>
          {save.isPending ? "Saving…" : "Save for fleet"}
        </Button>
      </div>
      {settings.isError && <Button variant="outline" onClick={() => void settings.refetch()}>Retry ZiVPN settings</Button>}
      <p className="text-xs text-muted-foreground">
        Stored on each managed ZiVPN node at its next check-in. The bundled ZiVPN server always uses its built-in obfs (hu``hqb`c) and listens on UDP 5667 while redirecting 6000-19999, so the ZiVPN app keeps using the default obfs and port range.
      </p>
    </SectionCard>
    <SectionCard title="UDP listeners" meta={<Button variant="outline" size="sm" onClick={() => void facts.refetch()} disabled={facts.isFetching}>Refresh</Button>}>
      {facts.isError && <p className="text-sm text-destructive">Could not refresh listener reports.</p>}
      {reported.length ? <ul className="divide-y">
        {reported.map((node) => {
          const report = facts.data?.[node.uuid] ?? facts.data?.[node.id];
          const endpoint = report?.zivpn;
          return <li key={node.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <div>
              <p className="font-medium">{node.tag || node.id}</p>
              <p className="text-xs text-muted-foreground">{report?.directAddress || node.vpnDomain || node.ip}{endpoint?.port ? ` · UDP ${endpoint.port}` : ""}</p>
            </div>
            <Badge variant={endpoint?.ready === true ? "success" : endpoint?.ready === false ? "destructive" : "outline"}>
              {endpoint?.ready === true ? "Listener bound" : endpoint?.ready === false ? "Listener unavailable" : "Awaiting listener report"}
            </Badge>
          </li>;
        })}
      </ul> : <p className="text-sm text-muted-foreground">{facts.isPending ? "Loading node reports…" : "No ZiVPN nodes reported."}</p>}
    </SectionCard>
  </>;
}
