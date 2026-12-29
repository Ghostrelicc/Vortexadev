import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ShieldOff, Plus, Trash2, Globe, Search, AlertTriangle, Sparkles } from "lucide-react";
import { api } from "@/lib/api";
import { useNodes } from "@/lib/nodes-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/lib/toast";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";
import { Card } from "@/components/ui/card";
import { ScopeSelector } from "@/components/scope-pills";

// This route used to export a loader and NO component, so /blocklist rendered
// an empty page: the data was fetched and then thrown away with nothing to
// draw it.
export const Route = createFileRoute("/_authed/blocklist")({
  head: () => ({ meta: [
    { title: "Blocked sites — ReignovaX VPN" },
    { name: "description", content: "Manage blocked domains and node-specific site restrictions in ReignovaX VPN." },
    { property: "og:title", content: "Blocked sites — ReignovaX VPN" },
    { property: "og:description", content: "Manage blocked domains and node-specific site restrictions in ReignovaX VPN." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: BlocklistPage,
});

const PRESETS: { label: string; domains: string[] }[] = [
  { label: "Adult (18+)", domains: [
    "pornhub.com","xvideos.com","xnxx.com","redtube.com","xhamster.com","youporn.com","brazzers.com","chaturbate.com","stripchat.com","onlyfans.com",
  ]},
  { label: "Torrents", domains: [
    "thepiratebay.org","1337x.to","rarbg.to","yts.mx","kickasstorrents.to","torrentgalaxy.to",
  ]},
  { label: "Ads / trackers", domains: [
    "doubleclick.net","googlesyndication.com","adservice.google.com","ads.yahoo.com","adnxs.com",
  ]},
  { label: "Social", domains: [
    "facebook.com","instagram.com","tiktok.com","twitter.com","x.com","snapchat.com",
  ]},
];

function BlocklistPage() {
  const qc = useQueryClient();
  // "global" = every node (pushed to all of them). Otherwise a single node id.
  const [scope, setScope] = useState<string>("global");
  const isGlobal = scope === "global";

  // The scope chips used to come from `api.nodes.list()`, which answers with
  // rows that carry neither `id` nor `name` — that is why this page rendered a
  // row of blank buttons. The fleet the rest of the panel draws lives in the
  // nodes store, so read it from there.
  const nodes = useNodes();

  const { data, isLoading } = useQuery({
    queryKey: ["blocklist"],
    queryFn: () => api.blocklist.list(),
    refetchInterval: 30_000,
  });
  const { data: nodeData } = useQuery({
    queryKey: ["blocklist-node", scope],
    queryFn: () => api.blocklist.nodeList(scope),
    enabled: !isGlobal,
    refetchInterval: 30_000,
  });

  const globalDomains = useMemo(() => data?.domains ?? [], [data]);
  const domains = useMemo(
    () => (isGlobal ? globalDomains : nodeData?.domains ?? []),
    [isGlobal, globalDomains, nodeData],
  );

  const [input, setInput] = useState("");
  const [filter, setFilter] = useState("");

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return domains;
    return domains.filter((d) => d.includes(q));
  }, [domains, filter]);

  const parse = (raw: string) =>
    raw
      .split(/[,\s]+/)
      .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
      .filter(Boolean);

  const saveNode = async (next: string[]) => {
    const res = await api.blocklist.nodeReplace(scope, Array.from(new Set(next)));
    qc.setQueryData(["blocklist-node", scope], res);
    return res;
  };

  const addMut = useMutation({
    mutationFn: async (raw: string) => {
      const parts = parse(raw);
      if (!isGlobal) return saveNode([...domains, ...parts]);
      return api.blocklist.add(parts);
    },
    onSuccess: (res) => {
      if (isGlobal) qc.setQueryData(["blocklist"], res);
      setInput("");
      toast.success(isGlobal ? "Blocked on all nodes" : "Blocked on this node", { important: true });
    },
    onError: (e: Error) => toast.error(e?.message || "Failed to update"),
  });

  const removeMut = useMutation({
    mutationFn: async (d: string) => {
      if (!isGlobal) return saveNode(domains.filter((x) => x !== d));
      return api.blocklist.remove(d);
    },
    onSuccess: (res) => {
      if (isGlobal) qc.setQueryData(["blocklist"], res);
      toast.success("Domain unblocked", { important: true });
    },
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
  });

  const presetMut = useMutation({
    mutationFn: async (list: string[]) => {
      if (!isGlobal) return saveNode([...domains, ...list]);
      return api.blocklist.add(list);
    },
    onSuccess: (res, list) => {
      if (isGlobal) qc.setQueryData(["blocklist"], res);
      toast.success(`Added ${list.length} domains`, { important: true });
    },
    onError: (e: Error) => toast.error(e?.message || "Action failed"),
  });


  return (
    <PageBody>
      <PageHeader
        icon={ShieldOff}
        title="Blocked sites"
        description="Blocked domains are pushed to node firewalls — globally or per node."
      />
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="border-destructive/40 bg-destructive/10 text-destructive">
          {domains.length} blocked {isGlobal ? "globally" : "on this node"}
        </Badge>
        <Badge variant="outline" className="text-muted-foreground">Applies to SSH &amp; Xray</Badge>
        {!isGlobal ? (
          <Badge variant="outline" className="text-muted-foreground">
            + {globalDomains.length} inherited from global
          </Badge>
        ) : null}
      </div>

      <ScopeSelector nodes={nodes ?? []} scope={isGlobal ? "" : scope} onScope={value => setScope(value || "global")} globalLabel="All nodes" />

      <section className="space-y-4 border-y border-border py-5">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            placeholder="example.com, another.com"
            aria-label="Domains to block"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && input.trim()) addMut.mutate(input); }}
          />
          <Button onClick={() => addMut.mutate(input)} disabled={!input.trim() || addMut.isPending}>
            {addMut.isPending ? "Adding…" : "Block"}
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <Button
              variant="outline"
              size="sm"
              key={p.label}
              onClick={() => presetMut.mutate(p.domains)}
              disabled={presetMut.isPending}
              className="gap-2"
            >
              <span>{p.label}</span><Badge variant="secondary">{p.domains.length}</Badge>
              <Plus className="h-4 w-4 text-muted-foreground group-hover:text-primary" />
            </Button>
          ))}
        </div>
      </section>

      <Card className="p-0">
        <CardHeaderRow
          title="Blocked domains"
          meta={
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter…"
                className="h-8 w-48 pl-8 text-xs"
              />
            </div>
          }
        />

        {isLoading ? (
          <div className="p-6 text-center text-sm text-muted-foreground">Loading…</div>
        ) : filtered.length === 0 ? (
          <EmptyState
            inset
            icon={Globe}
            title={domains.length === 0 ? "No sites blocked yet" : "No matches"}
            description={domains.length === 0 ? "Add a domain above or use a preset." : "Try another search term."}
          />
        ) : (
          <ul className="divide-y divide-border/60">
            {filtered.map((d) => (
              <li key={d} className="flex items-center justify-between px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-destructive/10 text-destructive">
                    <ShieldOff className="h-3.5 w-3.5" />
                  </div>
                  <span className="mono truncate text-sm">{d}</span>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => removeMut.mutate(d)}
                  disabled={removeMut.isPending}
                  className="text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

    </PageBody>
  );
}
