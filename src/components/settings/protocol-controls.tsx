import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { SectionCard } from "@/components/patterns/section-card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { api } from "@/lib/api";
import { clearNodeAlert } from "@/lib/node-alerts-store";
import { protocolUpdateLabels } from "@/lib/node-feed";
import { CF_PLAIN_PORTS, CF_TLS_PORTS } from "@/lib/transport-ports";

export function ProtocolListenersCard() {
  const query = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get() });
  const qc = useQueryClient();
  const [draft, setDraft] = useState<{ tlsPorts: number[]; plainPorts: number[] }>();
  const value = draft ?? { tlsPorts: query.data?.tlsPorts ?? [], plainPorts: query.data?.plainPorts ?? [] };
  const save = useMutation({
    mutationFn: () => api.settings.save(value),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["settings"] });
      setDraft(undefined);
      toast.success("Listener ports saved", { important: true });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const groups = [{ key: "tlsPorts" as const, title: "TLS ports", options: CF_TLS_PORTS },
    { key: "plainPorts" as const, title: "Plain HTTP ports", options: CF_PLAIN_PORTS }];
  return <SectionCard title="Shared listener ports">
    {query.isPending && <p className="text-sm text-muted-foreground">Loading listener ports…</p>}
    {query.isError && <Button variant="outline" onClick={() => void query.refetch()}>Retry listener settings</Button>}
    {query.data && <>
      <div className="grid gap-4 sm:grid-cols-2">
        {groups.map(({ key, title, options }) => <fieldset key={key} className="space-y-2">
          <legend className="mb-2 text-sm font-medium">{title}</legend>
          <div className="grid grid-cols-2 gap-2">
            {options.map((port) => <label key={port} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
              <Checkbox checked={value[key].includes(port)} disabled={save.isPending} onCheckedChange={(checked) =>
                setDraft({ ...value, [key]: checked ? [...value[key], port].sort((a, b) => a - b) : value[key].filter((p) => p !== port) })} />
              {port}
            </label>)}
          </div>
        </fieldset>)}
      </div>
      <Button onClick={() => save.mutate()} disabled={save.isPending || !draft || !value.tlsPorts.length || !value.plainPorts.length}>
        {save.isPending ? "Saving…" : "Save listener ports"}
      </Button>
    </>}
  </SectionCard>;
}

export function ProtocolUpdateAlerts() {
  const query = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get() });
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (enabled: boolean) => api.settings.save({ xrayUpdateAlerts: enabled }),
    onSuccess: async (_, enabled) => {
      qc.setQueryData(["settings"], query.data ? { ...query.data, xrayUpdateAlerts: enabled } : undefined);
      if (!enabled) {
        clearNodeAlert("xray:update");
        for (const key of Object.keys(protocolUpdateLabels)) clearNodeAlert(`protocol:update:${key}`);
      }
      await qc.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return <SectionCard title="Update alerts">
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={query.data?.xrayUpdateAlerts === true} disabled={!query.data || save.isPending}
        onCheckedChange={(enabled) => save.mutate(enabled === true)} />
      Alert me when protocol updates are available
    </label>
    {query.isError && <Button variant="outline" onClick={() => void query.refetch()}>Retry alert settings</Button>}
  </SectionCard>;
}
