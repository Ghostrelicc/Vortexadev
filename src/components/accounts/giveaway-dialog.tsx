import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Gift, Shuffle } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

type Recipient = { telegramId: string; telegramName?: string; blocked?: boolean };
type Track = "points" | "money" | "prepaid";
type Award = { name: string; status: string; ok: boolean };

export function GiveawayDialog({ open, onOpenChange, users }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  users: Recipient[];
}) {
  const [track, setTrack] = useState<Track>("points");
  const [amount, setAmount] = useState("");
  const [planId, setPlanId] = useState("");
  const [search, setSearch] = useState("");
  const [count, setCount] = useState("10");
  const [message, setMessage] = useState("");
  const [winners, setWinners] = useState<Recipient[]>([]);
  const [outcomes, setOutcomes] = useState<Award[]>([]);
  const [error, setError] = useState("");
  const [drawing, setDrawing] = useState(false);
  const [sending, setSending] = useState(false);
  const [finished, setFinished] = useState(false);
  const qc = useQueryClient();
  const plans = useQuery({ queryKey: ["plans"], queryFn: () => api.plans.list(), enabled: open && track === "prepaid" });

  useEffect(() => {
    if (!open) {
      setTrack("points");
      setAmount("");
      setPlanId("");
      setSearch("");
      setCount("10");
      setMessage("");
      setWinners([]);
      setOutcomes([]);
      setError("");
      setFinished(false);
    }
  }, [open]);

  const [searchTerm, setSearchTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const directory = useQuery<Recipient[]>({
    queryKey: ["giveaway-recipients", searchTerm], queryFn: () => api.users.list(searchTerm, 60),
    enabled: open && !!searchTerm, gcTime: 30_000,
  });
  const visible = (searchTerm ? directory.data ?? [] : users).filter(user => !user.blocked).slice(0, 60);
  const value = track === "prepaid" ? 1 : track === "money" ? Math.round(Number(amount) * 100) : Number(amount);
  const drawCount = Number(count);
  const ready = winners.length > 0 && Number.isInteger(value) && value > 0 && value <= 10_000_000 &&
    (track !== "prepaid" || !!planId);

  function select(user: Recipient, checked: boolean) {
    setWinners(current => checked
      ? current.length < 50 && !current.some(row => row.telegramId === user.telegramId) ? [...current, user] : current
      : current.filter(row => row.telegramId !== user.telegramId));
  }

  async function draw() {
    setDrawing(true);
    setError("");
    try {
      const result = await api.users.drawGiveaway(drawCount);
      setWinners(result.winners);
      if (result.winners.length < drawCount) {
        setError(result.winners.length === 0
          ? "No available Telegram users to draw from."
          : `Only ${result.winners.length} available user${result.winners.length === 1 ? "" : "s"} were drawn.`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not draw winners.");
    } finally {
      setDrawing(false);
    }
  }

  async function send() {
    if (!ready || sending || finished) return;
    setSending(true);
    setError("");
    const drawId = crypto.randomUUID();
    try {
      for (const winner of winners) {
        const name = winner.telegramName || winner.telegramId;
        try {
          const reply = await api.users.awardGiveaway({ drawId, telegramId: winner.telegramId,
            track, amount: value, planId: track === "prepaid" ? planId : undefined, message: message.trim() });
          const award = track === "prepaid"
            ? reply.accountIds.length ? "Account created" : "Prepaid credit saved. Account creation needs review."
            : "Wallet credited";
          setOutcomes(current => [...current, { name, status: award + (reply.notified ? " · Telegram sent" : " · Telegram delivery failed"), ok: reply.notified && (track !== "prepaid" || reply.accountIds.length > 0) }]);
        } catch (cause) {
          setOutcomes(current => [...current, { name, status: cause instanceof Error ? cause.message : "Award failed", ok: false }]);
        }
      }
    } finally {
      setSending(false);
      setFinished(true);
      await Promise.all([["users"], ["accounts"], ["wallet"], ["referrals-overview"]].map(queryKey =>
        qc.invalidateQueries({ queryKey })));
    }
  }

  return <Dialog open={open} onOpenChange={next => { if (!drawing && !sending) onOpenChange(next); }}>
    <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto bg-background">
      <DialogHeader><DialogTitle>Telegram giveaway</DialogTitle>
        <DialogDescription>Draw winners or choose up to 50 recipients.</DialogDescription>
      </DialogHeader>
      {!finished && !sending && <div className="grid gap-3">
        <div className="grid grid-cols-2 gap-2">
          <Label className="space-y-1.5">Prize
            <Select value={track} onValueChange={value => { setTrack(value as Track); setAmount(""); setPlanId(""); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="points">Referral points</SelectItem><SelectItem value="money">Gifted top-up</SelectItem><SelectItem value="prepaid">Plan account</SelectItem></SelectContent>
            </Select>
          </Label>
          {track === "prepaid" ? <Label className="space-y-1.5">Plan
            <Select value={planId} onValueChange={setPlanId}><SelectTrigger><SelectValue placeholder="Choose a plan" /></SelectTrigger>
              <SelectContent>{plans.data?.filter(p => p.nodeIds?.length).map(p => <SelectItem key={p.id} value={p.id}>{p.name}{p.active === false ? " (not on sale)" : ""}</SelectItem>)}</SelectContent>
            </Select>
          </Label> : <Label className="space-y-1.5">{track === "money" ? "Top-up in billing currency" : "Points per winner"}
            <Input type="number" min={track === "money" ? "0.01" : "1"} max={track === "money" ? "100000" : "10000000"} step={track === "money" ? "0.01" : "1"} value={amount} onChange={event => setAmount(event.target.value)} />
          </Label>}
        </div>
        <div className="flex items-center gap-2">
          <Input aria-label="Number of random winners" className="w-20" type="number" min={1} max={50} value={count} onChange={event => setCount(event.target.value)} />
          <Button variant="outline" size="sm" onClick={() => void draw()} disabled={drawing || !Number.isInteger(drawCount) || drawCount < 1 || drawCount > 50}><Shuffle /> {drawing ? "Drawing…" : "Draw randomly"}</Button>
          <span className="ml-auto text-xs text-muted-foreground">{winners.length} selected</span>
        </div>
        <Input aria-label="Search Telegram users" placeholder="Search Telegram users" value={search} onChange={event => setSearch(event.target.value)} />
        <div className="max-h-40 overflow-y-auto rounded-lg border">
          {visible.map(user => <label key={user.telegramId} className="flex items-center gap-2 border-b px-3 py-2 text-xs last:border-b-0">
            <Checkbox checked={winners.some(row => row.telegramId === user.telegramId)} onCheckedChange={checked => select(user, checked === true)} />
            <span className="min-w-0 truncate">{user.telegramName || user.telegramId}</span>
            {user.telegramName && <span className="ml-auto text-muted-foreground">{user.telegramId}</span>}
          </label>)}
          {!visible.length && <p className="px-3 py-2 text-xs text-muted-foreground">{directory.isFetching ? "Searching…" : "No matching users."}</p>}
        </div>
        {winners.length > 0 && <div className="flex max-h-20 flex-wrap gap-1 overflow-y-auto" aria-label="Selected winners">
          {winners.map(user => <button type="button" key={user.telegramId} onClick={() => select(user, false)}
            className="rounded-md border px-2 py-1 text-xs" aria-label={"Remove " + (user.telegramName || user.telegramId)}>{user.telegramName || user.telegramId} ×</button>)}
        </div>}
        <Label className="space-y-1.5">Winner message (optional)
          <Textarea rows={2} maxLength={1000} value={message} onChange={event => setMessage(event.target.value)} />
        </Label>
      </div>}
      {error && <p role="status" className="text-xs text-warning">{error}</p>}
      {(sending || finished) && <div className="space-y-2" aria-live="polite">
        <p className="text-sm font-medium">{sending ? `Sending awards · ${outcomes.length} / ${winners.length}` : `Giveaway complete · ${outcomes.length} processed`}</p>
        <ul className="max-h-64 divide-y overflow-y-auto">{outcomes.map((row, index) => <li key={index} className="py-2 text-xs">
          <p className="font-semibold">{row.name}</p><p className={row.ok ? "text-muted-foreground" : "text-warning"}>{row.status}</p>
        </li>)}</ul>
      </div>}
      <DialogFooter>{finished ? <Button onClick={() => onOpenChange(false)}>Done</Button> :
        <Button disabled={!ready || sending || drawing} onClick={() => void send()}><Gift /> {sending ? "Sending…" : "Award selected winners"}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
