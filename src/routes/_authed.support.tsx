import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Send, Paperclip, MessageCircle, User as UserIcon, ShieldCheck, RefreshCw, Ticket, Search } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { api, type SupportThread, type SupportMessage } from "@/lib/api";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { PageBody, PageHeader } from "@/components/patterns/page";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { EmptyState } from "@/components/patterns/empty-state";

export const Route = createFileRoute("/_authed/support")({
  head: () => ({ meta: [
{ title: "Support — ReignovaX VPN" },
{ name: "description", content: "Manage ReignovaX VPN customer support." },
{ property: "og:title", content: "Support — ReignovaX VPN" },
{ property: "og:description", content: "Manage ReignovaX VPN customer support." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: SupportPage,
});

function fmtTime(iso: string): string {
  if (!iso) return "";
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}
function fmtShort(iso: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    const now = new Date();
    if (d.toDateString() === now.toDateString())
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return d.toLocaleDateString();
  } catch { return ""; }
}

function SupportPage() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string>("");
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const threadsQ = useQuery({
    queryKey: ["support", "threads"],
    queryFn: () => api.support.threads(),
    refetchInterval: 12_000,
    placeholderData: (prev) => prev,
  });
  const threads = threadsQ.data?.threads ?? [];

  useEffect(() => {
    if (!selected && threads.length) setSelected(threads[0].telegramId);
  }, [selected, threads]);

  const messagesQ = useQuery({
    queryKey: ["support", "thread", selected],
    queryFn: () => api.support.messages(selected),
    enabled: !!selected,
    refetchInterval: 8_000,
    placeholderData: (prev) => prev,
  });
  const messages: SupportMessage[] = messagesQ.data?.messages ?? [];

  useEffect(() => {
    if (!selected) return;
    api.support.markRead(selected).catch(() => {});
    qc.invalidateQueries({ queryKey: ["support", "threads"] });
  }, [selected, messages.length, qc]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, selected]);

  const sendText = useMutation({
    mutationFn: async () => {
      if (!selected || !draft.trim()) return;
      return api.support.reply(selected, draft.trim());
    },
    onSuccess: (result) => {
      setDraft("");
      qc.invalidateQueries({ queryKey: ["support", "thread", selected] });
      qc.invalidateQueries({ queryKey: ["support", "threads"] });
      if (result?.queued) {
        const detail = (result?.deliveryError ?? "").toString().slice(0, 200);
        toast.warning(
          detail
            ? `Reply queued — ${detail}. Will retry automatically.`
            : "Reply saved and queued. Telegram delivery will retry automatically.",
        );
      }

    },
    onError: (e: any) => toast.error(e?.message ?? "Send failed"),
  });

  const sendFile = useMutation({
    mutationFn: async (file: File) => {
      if (!selected) return;
      await api.support.replyMedia(selected, file, draft.trim());
    },
    onSuccess: () => {
      setDraft("");
      if (fileRef.current) fileRef.current.value = "";
      qc.invalidateQueries({ queryKey: ["support", "thread", selected] });
      qc.invalidateQueries({ queryKey: ["support", "threads"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Upload failed"),
  });

  const activeThread = useMemo(
    () => threads.find(t => t.telegramId === selected),
    [threads, selected]
  );
  const visibleThreads = threads.filter(t => (!unreadOnly || t.unread > 0) && `${t.name} ${t.telegramId} ${t.lastText}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <PageBody>
      <PageHeader
        icon={Ticket}
        title="Support tickets"
        description="Replies from here or the Telegram bot land in the same thread."
        actions={
          <Button variant="ghost" size="sm" onClick={() => { threadsQ.refetch(); messagesQ.refetch(); }}>
            <RefreshCw className="h-4 w-4 mr-2" /> Refresh
          </Button>
        }
      />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
        {/* Thread list */}
        <section className="flex min-w-0 flex-col border-r border-border lg:max-h-[720px]">
          <CardHeaderRow icon={Ticket} title="Inbox" meta={<Badge variant="secondary">{threads.length}</Badge>} />
          <div className="space-y-3 p-4">
            <div className="relative"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Search support tickets" className="pl-9" placeholder="Search tickets…" value={search} onChange={e => setSearch(e.target.value)} /></div>
            <div className="flex gap-2"><Button size="sm" variant={unreadOnly ? "ghost" : "secondary"} onClick={() => setUnreadOnly(false)} aria-pressed={!unreadOnly}>All</Button><Button size="sm" variant={unreadOnly ? "secondary" : "ghost"} onClick={() => setUnreadOnly(true)} aria-pressed={unreadOnly}>Unread <Badge variant="outline">{threads.filter(t => t.unread > 0).length}</Badge></Button></div>
          </div>
          <div className="max-h-72 overflow-y-auto divide-y lg:max-h-none lg:flex-1">
            {threads.length === 0 && (
              <EmptyState inset title="No support messages yet" />
            )}
            {visibleThreads.map(t => (
              <ThreadRow
                key={t.telegramId}
                t={t}
                active={t.telegramId === selected}
                onClick={() => setSelected(t.telegramId)}
              />
            ))}
          </div>
          {threads.length > 0 && visibleThreads.length === 0 && <EmptyState inset title="No matching tickets" />}
        </section>

        {/* Chat pane */}
        <Card className="flex h-[600px] min-w-0 flex-col overflow-hidden p-0 lg:h-[720px]">
          {!activeThread ? (
            <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground">
              Select a conversation
            </div>
          ) : (
            <>
              <CardHeaderRow
                icon={UserIcon}
                title={<span className="truncate">{activeThread.name}</span>}
                subtitle={
                  <span className="text-[11px] text-muted-foreground truncate">
                    Telegram ID: <span className="mono">{activeThread.telegramId}</span>
                    {activeThread.accountId ? <> · Account #{activeThread.accountId}</> : null}
                  </span>
                }
                meta={(() => {
                  // The agent reports the thread total; older payloads omit it,
                  // so fall back to what we actually rendered instead of "msgs".
                  const n = activeThread.total ?? messages.length;
                  return n > 0 ? (
                    <Badge variant="secondary">
                      {n} {n === 1 ? "msg" : "msgs"}
                    </Badge>
                  ) : null;
                })()}
              />

              <div ref={scrollRef} className="flex-1 overflow-y-auto bg-muted/20 p-4 space-y-3">
                {messages.length === 0 && (
                  <EmptyState inset title="No messages in this conversation yet" />
                )}
                {messages.map(m => (
                  <MessageBubble key={m.id} m={m} />
                ))}
              </div>

              <form
                className="flex items-end gap-2 border-t p-4"
                onSubmit={(e) => { e.preventDefault(); sendText.mutate(); }}
              >
                <input
                  ref={fileRef} type="file" className="hidden"
                  accept="image/*,video/*,audio/*,application/pdf,application/zip,.doc,.docx,.txt"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) sendFile.mutate(f);
                  }}
                />
                <Button type="button" variant="ghost" size="icon"
                  onClick={() => fileRef.current?.click()}
                  disabled={sendFile.isPending}
                  title="Attach media">
                  <Paperclip className="h-4 w-4" />
                </Button>
                <Input
                  className="flex-1"
                  placeholder="Type a reply…"
                  aria-label="Reply message"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={sendText.isPending}
                />
                <Button type="submit" size="icon"
                  disabled={!draft.trim() || sendText.isPending}
                  title="Send">
                  <Send className="h-4 w-4" />
                </Button>
              </form>
            </>
          )}
        </Card>
      </div>
    </PageBody>
  );
}

function ThreadRow({ t, active, onClick }: { t: SupportThread; active: boolean; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      onClick={onClick}
      className={cn(
        "h-auto w-full justify-start rounded-none whitespace-normal p-4 text-left hover:bg-muted/60 transition flex gap-3 items-start",
        active && "bg-primary/10 border-l-2 border-primary"
      )}
    >
      <Avatar name={t.name} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <div className="font-medium truncate flex-1">{t.name || t.telegramId}</div>
          <div className="text-xs text-muted-foreground shrink-0">{fmtShort(t.lastAt)}</div>
        </div>
        <div className="text-xs text-muted-foreground truncate">
          {t.lastSender === "admin" ? "You: " : ""}{t.lastText || "(no preview)"}
        </div>
      </div>
      {t.unread > 0 && (
        <Badge className="ml-1 bg-primary text-primary-foreground">{t.unread}</Badge>
      )}
    </Button>
  );
}

function Avatar({ name }: { name: string }) {
  const initial = (name || "?").trim().charAt(0).toUpperCase();
  return (
    <div className="h-9 w-9 rounded-full bg-primary/15 border border-primary/30 flex items-center justify-center text-sm font-semibold text-primary shrink-0">
      {initial || <UserIcon className="h-4 w-4" />}
    </div>
  );
}

function MessageBubble({ m }: { m: SupportMessage }) {
  const isAdmin = m.sender === "admin";
  const queued = isAdmin && !m.deliveredAt;
  const err = (m.deliveryError || "").trim();
  const errLow = err.toLowerCase();
  const isBlocked = errLow.includes("blocked");
  const isNotStarted = errLow.includes("hasn't started") || errLow.includes("chat not found") || errLow.includes("initiate conversation");
  const isDeactivated = errLow.includes("deactivated");
  const isPermanent = isBlocked || isNotStarted || isDeactivated;
  const statusLabel = queued ? (isPermanent ? "Undeliverable" : "Queued") : "Delivered";
  return (
    <div className={cn("flex", isAdmin ? "justify-end" : "justify-start")}>
      <div className={cn(
        "max-w-[90%] sm:max-w-[80%] rounded-lg px-4 py-3 elev-1 border text-sm",
        isAdmin
          ? "bg-primary text-primary-foreground border-primary/40 rounded-br-sm"
          : "bg-card border-border rounded-bl-sm"
      )}>
        <MediaBlock m={m} />
        {m.text && <div className="whitespace-pre-wrap break-words">{m.text}</div>}
        {m.caption && !m.text && <div className="whitespace-pre-wrap break-words">{m.caption}</div>}
        <div className={cn(
          "mt-1 flex items-center gap-1 text-xs",
          isAdmin ? "text-primary-foreground/70 justify-end" : "text-muted-foreground"
        )}>
          {isAdmin && <ShieldCheck className="h-3 w-3" />}
          <span>{fmtTime(m.createdAt)}</span>
          {isAdmin && (
            <span title={queued && err ? err : ""}>
              · {statusLabel}
            </span>
          )}
        </div>
        {queued && (
          <div className="mt-2 rounded-md bg-destructive/15 text-foreground text-xs px-2 py-1 border border-destructive/30">
            <div className="font-semibold text-destructive">
              {isPermanent ? "Cannot deliver to Telegram" : "Not yet delivered to Telegram"}
            </div>
            {err && <div className="opacity-90 break-words mt-0.5">{err}</div>}
            {!isPermanent && (
              <div className="opacity-80 mt-0.5">Waiting for Telegram delivery.</div>
            )}
            {isPermanent && (
              <div className="opacity-80 mt-0.5">Delivery paused.</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}


function MediaBlock({ m }: { m: SupportMessage }) {
  if (!m.fileId || !m.mediaType) return null;
  const url = api.support.fileUrl(m.fileId, (m.bot as any) || "main");
  if (m.mediaType === "photo" || m.mediaType === "sticker") {
    return <img src={url} alt="" className="max-h-64 rounded-lg mb-1" loading="lazy" />;
  }
  if (m.mediaType === "video" || m.mediaType === "animation") {
    return <video src={url} controls className="max-h-64 rounded-lg mb-1" />;
  }
  if (m.mediaType === "audio" || m.mediaType === "voice") {
    return <audio src={url} controls className="mb-1 w-full" />;
  }
  return (
    <a href={url} target="_blank" rel="noopener" className="underline mb-1 inline-block">
      <Paperclip className="mr-1 inline size-3.5" /> Download {m.mediaType}
    </a>
  );
}