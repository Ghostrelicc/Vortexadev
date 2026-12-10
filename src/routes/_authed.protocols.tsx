import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { KeyRound, Layers, Network, Send, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { SshMessagesCard } from "@/components/settings/ssh-messages-card";
import { ZivpnObfsCard } from "@/components/settings/zivpn-obfs-card";
import { WireguardSettingsCard } from "@/components/settings/wireguard-settings-card";
import { MtprotoSettingsCard } from "@/components/mtproto/mtproto-settings-card";

const TITLE = "Protocols — ReignovaX VPN";
const DESCRIPTION = "SSH, ZiVPN, WireGuard and Telegram proxy settings for every server in one place.";

const TABS = ["ssh", "zivpn", "wireguard", "mtproto"] as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute("/_authed/protocols")({
  validateSearch: (s: Record<string, unknown>): { tab?: Tab } =>
    TABS.includes(s.tab as Tab) ? { tab: s.tab as Tab } : {},
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ProtocolsPage,
});

function ProtocolsPage() {
  const { tab } = Route.useSearch();
  const navigate = useNavigate({ from: "/protocols" });
  const current: Tab = tab ?? "ssh";

  return (
    <PageBody>
      <PageHeader
        icon={Layers}
        title="Protocols"
        actions={
          <Button asChild variant="outline">
            <Link to="/settings">Panel settings</Link>
          </Button>
        }
      />

      <Tabs
        value={current}
        onValueChange={(v) => navigate({ search: { tab: v as Tab }, replace: true })}
        className="space-y-4"
      >
        <TabsList className="grid w-full grid-cols-2 gap-1 sm:grid-cols-4">
          <TabsTrigger value="ssh" className="gap-1"><Terminal className="h-3.5 w-3.5" /> SSH</TabsTrigger>
          <TabsTrigger value="zivpn" className="gap-1"><Network className="h-3.5 w-3.5" /> ZiVPN</TabsTrigger>
          <TabsTrigger value="wireguard" className="gap-1"><KeyRound className="h-3.5 w-3.5" /> WireGuard</TabsTrigger>
          <TabsTrigger value="mtproto" className="gap-1"><Send className="h-3.5 w-3.5" /> Telegram proxy</TabsTrigger>
        </TabsList>

        <TabsContent value="ssh" className="space-y-4">
          <SshMessagesCard />
        </TabsContent>

        <TabsContent value="zivpn" className="space-y-4">
          <ZivpnObfsCard />
        </TabsContent>

        <TabsContent value="wireguard" className="space-y-4">
          <WireguardSettingsCard />
        </TabsContent>

        <TabsContent value="mtproto" className="space-y-4">
          <MtprotoSettingsCard />
        </TabsContent>
      </Tabs>
    </PageBody>
  );
}
