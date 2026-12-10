import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Server, Users, Wallet } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UserLogsTab } from "@/components/activity-log/user-logs-tab";
import { WalletLogsTab } from "@/components/activity-log/wallet-logs-tab";
import { NodeLogsTab } from "@/components/activity-log/node-logs-tab";
import { PageBody, PageHeader } from "@/components/patterns/page";

type Tab = "users" | "wallet" | "nodes";

export const Route = createFileRoute("/_authed/logs")({
  validateSearch: (s: Record<string, unknown>): { tab?: Tab } => ({
    tab: s.tab === "wallet" || s.tab === "nodes" || s.tab === "users" ? s.tab : undefined,
  }),
  head: () => ({ meta: [
    { title: "Logs — ReignovaX VPN" },
    { name: "description", content: "User, wallet and node activity across your ReignovaX VPN panel." },
    { property: "og:title", content: "Logs — ReignovaX VPN" },
    { property: "og:description", content: "User, wallet and node activity across your ReignovaX VPN panel." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: LogsPage,
});

function LogsPage() {
  const { tab = "users" } = Route.useSearch();
  const navigate = useNavigate({ from: "/logs" });
  return (
    <PageBody>
      <PageHeader title="Activity logs" />
      <Tabs value={tab} onValueChange={(v) => navigate({ search: { tab: v as Tab }, replace: true })}>
        <TabsList aria-label="Log category" className="grid h-auto w-full grid-cols-3 sm:inline-flex sm:w-auto">
          <TabsTrigger value="users" className="gap-1.5 text-xs"><Users className="h-3.5 w-3.5" />Users</TabsTrigger>
          <TabsTrigger value="wallet" className="gap-1.5 text-xs"><Wallet className="h-3.5 w-3.5" />Wallet</TabsTrigger>
          <TabsTrigger value="nodes" className="gap-1.5 text-xs"><Server className="h-3.5 w-3.5" />Nodes</TabsTrigger>
        </TabsList>
        <TabsContent value="users" className="mt-4"><UserLogsTab /></TabsContent>
        <TabsContent value="wallet" className="mt-4"><WalletLogsTab /></TabsContent>
        <TabsContent value="nodes" className="mt-4"><NodeLogsTab /></TabsContent>
      </Tabs>
    </PageBody>
  );
}
