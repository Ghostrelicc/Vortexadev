import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Terminal } from "lucide-react";
import { toast } from "@/lib/toast";
import { api } from "@/lib/api";
import { stripAttribution, withAttribution } from "@/lib/brand";
import { SERVER_BANNER_BLOCK, SERVER_MESSAGE_BLOCK } from "@/lib/ssh-banner-defaults";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { BannerPreview } from "@/components/banner-preview";
import { SectionCard } from "@/components/patterns/section-card";

/** SSH pre-auth banner + post-login server message (Protocols → SSH). */
export function SshMessagesCard() {
  const { data: settings, isLoading } = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.settings.get(),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
  const [f, setF] = useState<any>({});
  useEffect(() => {
    if (!settings) return;
    // The credit seal is stripped from the editor and re-applied on save.
    const s: any = { ...settings };
    setF({
      sshBanner: typeof s.sshBanner === "string" ? stripAttribution(s.sshBanner) : s.sshBanner,
      sshServerMessage: typeof s.sshServerMessage === "string" ? stripAttribution(s.sshServerMessage) : s.sshServerMessage,
      sshBannerEnabled: s.sshBannerEnabled,
      sshServerMessageEnabled: s.sshServerMessageEnabled,
    });
  }, [settings]);
  const qc = useQueryClient();

  // The banner / server-message buttons save ONLY those fields. Sending the
  // whole form meant any unrelated invalid field rejected the request before
  // the banner was written, so a reload brought the old text back.
  const saveSshMessages = useMutation({
    onError: (e: Error) => toast.error(e?.message || "Could not save"),
    mutationFn: async (which: "banner" | "message") => {
      const payload: {
        sshBanner?: string;
        sshServerMessage?: string;
        sshBannerEnabled?: boolean;
        sshServerMessageEnabled?: boolean;
      } = {};
      if (which === "banner") {
        payload.sshBanner = withAttribution(String(f.sshBanner ?? ""));
        payload.sshBannerEnabled = f.sshBannerEnabled !== false;
      } else {
        const msg = String(f.sshServerMessage ?? "");
        payload.sshServerMessage = msg.trim() ? withAttribution(msg) : "";
        payload.sshServerMessageEnabled = f.sshServerMessageEnabled !== false;
      }
      const saved = await api.settings.saveSshMessages(payload);
      // Keep the web-side copy in step for panels whose nodes check in there.
      try {
        await fetch("/api/panel/banner", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            template: saved.sshBanner,
            enabled: saved.sshBannerEnabled,
            message: saved.sshServerMessage,
            messageEnabled: saved.sshServerMessageEnabled,
          }),
        });
      } catch { /* best effort — the panel server already stored it */ }
      return saved;
    },
    onSuccess: (saved, which) => {
      const stored = {
        sshBanner: saved.sshBanner,
        sshServerMessage: saved.sshServerMessage,
        sshBannerEnabled: saved.sshBannerEnabled,
        sshServerMessageEnabled: saved.sshServerMessageEnabled,
      };
      qc.setQueryData(["settings"], (prev: any) => (prev ? { ...prev, ...stored } : prev));
      setF((cur: any) => ({
        ...cur,
        ...(which === "banner"
          ? { sshBanner: stripAttribution(saved.sshBanner), sshBannerEnabled: saved.sshBannerEnabled }
          : {
              sshServerMessage: stripAttribution(saved.sshServerMessage),
              sshServerMessageEnabled: saved.sshServerMessageEnabled,
            }),
      }));
      toast.success(which === "banner" ? "SSH banner saved" : "Server message saved", { important: true });
    },
  });

  if (isLoading && !settings) return <div className="h-48 animate-pulse rounded-xl bg-muted" />;

  return (
    <>
          <SectionCard title={<span className="flex items-center gap-2"><Terminal className="h-4 w-4 text-primary" /> SSH banner</span>}>

            <label className="flex items-center gap-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
              <Switch
                checked={f.sshBannerEnabled !== false}
                onCheckedChange={(v) => setF({ ...f, sshBannerEnabled: v })}
              />
              <span className="text-sm font-medium">Show the pre-auth SSH banner</span>
            </label>

            <div className={`space-y-1.5 ${f.sshBannerEnabled === false ? "opacity-50" : ""}`}>
              <Label>Banner template</Label>
              <Textarea
                rows={14}
                spellCheck={false}
                disabled={f.sshBannerEnabled === false}
                className="mono text-xs leading-relaxed"
                value={f.sshBanner ?? ""}
                onChange={(e) => setF({ ...f, sshBanner: e.target.value })}
                placeholder={SERVER_BANNER_BLOCK}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline"
                  onClick={() => setF({ ...f, sshBanner: SERVER_BANNER_BLOCK })}>
                  Reset to default
                </Button>
                <Button size="sm" onClick={() => saveSshMessages.mutate("banner")} disabled={saveSshMessages.isPending}>
                  Save banner
                </Button>
              </div>
            </div>

            <BannerPreview
              label="Live preview"
              text={f.sshBanner ?? SERVER_BANNER_BLOCK}
            />

            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">Available variables</summary>
              <p className="mt-2 leading-relaxed">
                Per-user: {"{USERNAME}"} {"{EXPIRES}"} {"{DAYS_LEFT}"} {"{USED_GB}"} {"{QUOTA_GB}"} {"{STATUS}"} — resolved by the panel.<br />
                Per-node: {"{SERVER_LINE}"} {"{SERVER_COUNTRY}"} {"{SERVER_FLAG}"} {"{SERVER_NODE}"} {"{SERVER_CITY}"} {"{SERVER_SEQ}"} — resolved on each node.
              </p>
            </details>
          </SectionCard>

          <SectionCard title={<span className="flex items-center gap-2"><Terminal className="h-4 w-4 text-primary" /> SSH server message</span>}>

            <label className="flex items-center gap-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
              <Switch
                checked={f.sshServerMessageEnabled !== false}
                onCheckedChange={(v) => setF({ ...f, sshServerMessageEnabled: v })}
              />
              <span className="text-sm font-medium">Show the server message after login</span>
            </label>

            <div className={`space-y-1.5 ${f.sshServerMessageEnabled === false ? "opacity-50" : ""}`}>
              <Label>Server message</Label>
              <Textarea
                rows={12}
                spellCheck={false}
                disabled={f.sshServerMessageEnabled === false}
                className="mono text-xs leading-relaxed"
                value={f.sshServerMessage ?? ""}
                onChange={(e) => setF({ ...f, sshServerMessage: e.target.value })}
                placeholder={SERVER_MESSAGE_BLOCK}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline"
                  onClick={() => setF({ ...f, sshServerMessage: SERVER_MESSAGE_BLOCK })}>
                  Use colourful usage policy
                </Button>
                <Button size="sm" onClick={() => saveSshMessages.mutate("message")} disabled={saveSshMessages.isPending}>
                  Save server message
                </Button>
              </div>
            </div>

            <BannerPreview label="Message preview" text={f.sshServerMessage ?? SERVER_MESSAGE_BLOCK} />
          </SectionCard>
    </>
  );
}
