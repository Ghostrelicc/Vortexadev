import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Send, Paperclip, MessageCircle, User as UserIcon, ShieldCheck, Ticket, Search, ArrowLeft, ArrowDown, X } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { api, type SupportThread, type SupportMessage } from "@/lib/api";
import { toast } from "@/lib/toast";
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
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft = drafts[selected] || "";
  const [attachments, setAttachments] = useState<Record<string, File | undefined>>({});
  const activeFile = attachments[selected] ?? null;
  const [search, setSearch] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const [visible, setVisible] = useState(true);
  const lastRead = useRef<{ thread: string; id: number } | null>(null);

  const threadsQ = useQuery({
    queryKey: ["support", "threads"],
    queryFn: () => api.support.threads(),
  });
  const threads = threadsQ.data?.threads ?? [];

  useEffect(() => {
    const sync = () => setVisible(!document.hidden);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);

  const messagesQ = useQuery({
    queryKey: ["support", "thread", selected],
    queryFn: () => api.support.messages(selected),
    enabled: !!selected,
    refetchInterval: 30_000,
  });
  const messages: SupportMessage[] = messagesQ.data?.messages ?? [];
  const latestId = Number(messages.at(-1)?.id ?? 0);
  const activeThread = useMemo(() => threads.find((thread) => thread.telegramId === selected), [threads, selected]);
  useEffect(() => {
    if (selected && activeThread?.lastId && activeThread.lastId > latestId) {
      void messagesQ.refetch({ cancelRefetch: false });
    }
  }, [selected, activeThread?.lastId]);

  useEffect(() => {
    if (!selected || !visible || !atEnd || !latestId || !activeThread?.unread ||
        lastRead.current?.thread === selected && lastRead.current.id >= latestId) return;
    const boundary = { thread: selected, id: latestId };
    lastRead.current = boundary;
    void api.support.markRead(selected, latestId).then(() => {
      void qc.invalidateQueries({ queryKey: ["support", "unread"] });
      void qc.invalidateQueries({ queryKey: ["support", "threads"] });
    }).catch(() => { if (lastRead.current === boundary) lastRead.current = null; });
  }, [selected, latestId, activeThread?.unread, messagesQ.dataUpdatedAt, atEnd, visible, qc]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && atEnd) el.scrollTop = el.scrollHeight;
  }, [latestId, selected, atEnd]);

  const send = useMutation({
    mutationFn: ({ thread, text, file }: { thread: string; text: string; file: File | null }) =>
      file ? api.support.replyMedia(thread, file, text) : api.support.reply(thread, text),
    onSuccess: (result, { thread, text, file }) => {
      setDrafts((previous) => previous[thread]?.trim() === text ? { ...previous, [thread]: "" } : previous);
      if (file) setAttachments((previous) => previous[thread] === file ? { ...previous, [thread]: undefined } : previous);
      qc.invalidateQueries({ queryKey: ["support", "thread", thread] });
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

  const closeTicket = useMutation({
    mutationFn: (id: string) => api.support.close(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["support", "threads"] }); toast.success("Ticket closed", { important: true }); },
    onError: (error: Error) => toast.error(error.message),
  });
  const visibleThreads = threads.filter(t => (!unreadOnly || t.unread > 0) && `${t.name} ${t.telegramId} ${t.lastText}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <PageBody>
      <PageHeader
        icon={Ticket}
        title="Support inbox"
      />

      <div className="grid grid-cols-1 overflow-hidden rounded-xl border bg-card lg:grid-cols-[minmax(250px,320px)_minmax(0,1fr)]">
        {/* Thread list */}
        <section aria-label="Conversations" className={cn("min-w-0 flex-col lg:flex lg:h-[min(74vh,760px)] lg:border-r", selected ? "hidden" : "flex")}>
          <CardHeaderRow icon={Ticket} title="Inbox" meta={<Badge variant="secondary">{threads.length}</Badge>} />
          <div className="space-y-3 p-4">
            <div className="relative"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Search support tickets" className="pl-9" placeholder="Search tickets…" value={search} onChange={e => setSearch(e.target.value)} /></div>
            <div className="flex gap-2"><Button size="sm" variant={unreadOnly ? "ghost" : "secondary"} onClick={() => setUnreadOnly(false)} aria-pressed={!unreadOnly}>All</Button><Button size="sm" variant={unreadOnly ? "secondary" : "ghost"} onClick={() => setUnreadOnly(true)} aria-pressed={unreadOnly}>Unread <Badge variant="outline">{threads.filter(t => t.unread > 0).length}</Badge></Button></div>
          </div>
          <div className="max-h-[65vh] overflow-y-auto divide-y lg:max-h-none lg:flex-1">
            {threadsQ.isPending && <p role="status" className="p-4 text-sm text-muted-foreground">Loading conversations…</p>}
            {threadsQ.isError && <Button variant="ghost" size="sm" onClick={() => void threadsQ.refetch()}>Retry loading conversations</Button>}
            {threadsQ.isSuccess && threads.length === 0 && (
              <EmptyState inset title="No support messages yet" />
            )}
            {visibleThreads.map(t => (
              <ThreadRow
                key={t.telegramId}
                t={t}
                active={t.telegramId === selected}
                onClick={() => { setAtEnd(true); setSelected(t.telegramId); }}
              />
            ))}
          </div>
          {threads.length > 0 && visibleThreads.length === 0 && <EmptyState inset title="No matching tickets" />}
        </section>

        {/* Chat pane */}
        <Card className={cn("h-[min(76dvh,760px)] min-w-0 flex-col overflow-hidden rounded-none border-0 p-0 shadow-none lg:flex lg:h-[min(74vh,760px)]", selected ? "flex" : "hidden")}>
          {!activeThread ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <EmptyState
                icon={MessageCircle}
                title="No conversation selected"
                description="Choose a ticket from the inbox to read the thread and reply."
              />
            </div>
          ) : (
            <>
              <Button variant="ghost" size="sm" className="m-2 self-start lg:hidden" onClick={() => setSelected("")}>
                <ArrowLeft /> All conversations
              </Button>
              <CardHeaderRow
                icon={UserIcon}
                title={<span className="truncate">{activeThread.name}</span>}
                subtitle={
                  <span className="text-caption text-muted-foreground truncate">
                    Telegram ID: <span className="mono">{activeThread.telegramId}</span>
                    {activeThread.accountId ? <> · Account #{activeThread.accountId}</> : null}
                  </span>
                }
                meta={activeThread.open === false ? <Badge variant="secondary">Closed</Badge>
                  : <Button size="sm" variant="outline" disabled={closeTicket.isPending}
                      onClick={() => closeTicket.mutate(activeThread.telegramId)}>Close ticket</Button>}
              />

              <div ref={scrollRef} role="log" aria-label="Conversation messages" aria-live="polite" onScroll={(event) => {
                const element = event.currentTarget;
                setAtEnd(element.scrollHeight - element.scrollTop - element.clientHeight < 80);
              }} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-muted/20 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-[size:18px_18px] p-4">
                {messagesQ.isPending && <p className="text-sm text-muted-foreground">Loading messages…</p>}
                {messagesQ.isError && <Button variant="ghost" size="sm" onClick={() => void messagesQ.refetch()}>Retry loading messages</Button>}
                {messagesQ.isSuccess && messages.length === 0 && (
                  <EmptyState inset title="No messages in this conversation yet" />
                )}
                {messages.map(m => (
                  <MessageBubble key={m.id} m={m} />
                ))}
              </div>
              {!atEnd && <Button variant="secondary" size="sm" className="-mt-10 mr-4 self-end" onClick={() => setAtEnd(true)}><ArrowDown /> Latest messages</Button>}
              {activeFile && <div className="flex items-center gap-2 border-t px-4 py-2 text-sm">
                <Paperclip className="size-4" /><span className="min-w-0 flex-1 truncate">{activeFile.name}</span>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove attachment" onClick={() => setAttachments((previous) => ({ ...previous, [selected]: undefined }))}><X /></Button>
              </div>}

              <form
                className="flex items-end gap-2 border-t p-4"
                onSubmit={(e) => { e.preventDefault(); if (!send.isPending && (draft.trim() || activeFile)) send.mutate({ thread: selected, text: draft.trim(), file: activeFile }); }}
              >
                <input
                  ref={fileRef} type="file" className="hidden"
                  accept="image/*,video/*,audio/*,application/pdf,application/zip,.doc,.docx,.txt"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) setAttachments((previous) => ({ ...previous, [selected]: f }));
                    e.target.value = "";
                  }}
                />
                <Button type="button" variant="ghost" size="icon"
                  onClick={() => fileRef.current?.click()}
                  disabled={send.isPending}
                  aria-label="Attach a file" title="Attach a file">
                  <Paperclip className="h-4 w-4" />
                </Button>
                <Input
                  className="flex-1"
                  placeholder="Type a reply…"
                  aria-label="Reply message"
                  value={draft}
                  onChange={(e) => { const value = e.target.value; setDrafts((previous) => ({ ...previous, [selected]: value })); }}
                />
                <Button type="submit" size="icon"
                  disabled={(!draft.trim() && !activeFile) || send.isPending}
                  aria-label="Send reply" title="Send reply">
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
      aria-current={active ? "true" : undefined}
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
