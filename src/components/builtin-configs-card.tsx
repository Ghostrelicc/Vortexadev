import { useEffect, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layers, Pencil } from "lucide-react";
import { toast } from "sonner";
import { SectionCard } from "@/components/patterns/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { builtinSpiderPaths, nodeBuiltins, type BuiltinConfig } from "@/lib/node-builtins";
import { realityTcpSpiderPath, FINGERPRINTS, SECURITY_LABEL, TRANSPORT_LABEL } from "@/lib/node-configs";
import { getOwnSlotOpts, getSlotDomain, setSlotDomain, setSlotOpts, type Proto, type Transport } from "@/lib/node-proto-roots-store";
import { syncPolicyToNodes, type NodeRow } from "@/lib/nodes-store";
import { syncFleetToAgent } from "@/lib/fleet-sub-sync";
import { req } from "@/lib/api";
import { cleanNodeReality } from "@/lib/reality-link";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Slot = { proto: string; net: BuiltinConfig["net"]; sec: BuiltinConfig["sec"]; ports: number[] };

let tick = 0;
function bump() {
  tick++;
  window.dispatchEvent(new Event("grvpn:node-proto-roots"));
}
function subscribe(fn: () => void) {
  const h = () => { tick++; fn(); };
  window.addEventListener("grvpn:node-proto-roots", h);
  return () => window.removeEventListener("grvpn:node-proto-roots", h);
}

export function groupSlots(list: BuiltinConfig[]): Slot[] {
  const map = new Map<string, Slot>();
  for (const d of list) {
    const k = `${d.proto}|${d.net}|${d.sec}`;
    const cur = map.get(k);
    if (cur) { if (!cur.ports.includes(d.port)) cur.ports.push(d.port); }
    else map.set(k, { proto: d.proto, net: d.net, sec: d.sec, ports: [d.port] });
  }
  return [...map.values()];
}

const slotSec = (s: Slot) => (s.sec === "ntls" ? "ntls" : "tls") as "tls" | "ntls";
const slotNet = (s: Slot) => (s.sec === "reality" ? `reality-${s.net}` : s.net) as Transport;

export function BuiltinConfigsCard({ row }: { row: NodeRow }) {
  useSyncExternalStore(subscribe, () => tick, () => 0);
  const [editing, setEditing] = useState<Slot | null>(null);
  const [realityEdit, setRealityEdit] = useState<Slot | null>(null);
  const { data } = useQuery({
    queryKey: ["reality-nodes"],
    queryFn: () => req<Record<string, unknown>>("/reality/nodes"),
    staleTime: 15_000,
  });
  const facts = cleanNodeReality(data?.[row.uuid] ?? data?.[row.id]);
  const slots = groupSlots(nodeBuiltins(row, facts));
  if (!slots.length) return null;
  const protos = [...new Set(slots.map((s) => s.proto))];

  return (
    <SectionCard icon={Layers} title="Main configs" meta={<Badge variant="outline">Address, host and SNI editable</Badge>}>
      <div className="space-y-4">
        {protos.map((p) => (
          <div key={p} className="space-y-1.5">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{p.toUpperCase()}</div>
            <div className="divide-y divide-border/60 rounded-lg border border-border/60">
              {slots.filter((s) => s.proto === p).map((s) => {
                const address = getSlotDomain(row.id, s.proto as Proto, slotNet(s), slotSec(s));
                const own = getOwnSlotOpts(row.id, s.proto as Proto, slotNet(s), slotSec(s));
                const directAddress = s.net === "tcp" && !own.host ? facts?.directAddress : undefined;
                return (
                  <div key={`${s.proto}-${s.net}-${s.sec}`} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold">{`${s.proto.toUpperCase()} - ${TRANSPORT_LABEL[s.net]} - ${SECURITY_LABEL[s.sec]}`}</div>
                      <div className="truncate font-mono text-xs text-muted-foreground">
                        {address || directAddress || row.vpnDomain || row.ip} · :{s.ports.join(", ")}
                        {own.host ? ` · host ${own.host}` : ""}
                        {own.sni ? ` · SNI ${own.sni}` : ""}
                      </div>
                    </div>
                    <Badge variant="outline">{SECURITY_LABEL[s.sec]}</Badge>
                    <Button size="icon" variant="ghost" aria-label={`Edit ${s.proto} ${s.net} ${s.sec}`} onClick={() => (s.sec === "reality" ? setRealityEdit(s) : setEditing(s))}>
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {realityEdit && <RealityDialog row={row} slot={realityEdit} onClose={() => setRealityEdit(null)} />}
      {editing && <BuiltinDialog row={row} slot={editing} onClose={() => setEditing(null)} />}
    </SectionCard>
  );
}

function BuiltinDialog({ row, slot, onClose }: { row: NodeRow; slot: Slot; onClose: () => void }) {
  const proto = slot.proto as Proto;
  const net = slotNet(slot);
  const sec = slotSec(slot);
  const own = getOwnSlotOpts(row.id, proto, net, sec);
  const [address, setAddress] = useState(getSlotDomain(row.id, proto, net, sec));
  const [host, setHost] = useState(own.host ?? "");
  const [sni, setSni] = useState(own.sni ?? "");
  const tls = slot.sec === "tls";
  const save = () => {
    setSlotDomain(row.id, proto, net, sec, address);
    setSlotOpts(row.id, proto, net, sec, { sni: tls ? sni : "", host, allowInsecure: own.allowInsecure });
    bump();
    syncPolicyToNodes(row.id);
    void syncFleetToAgent();
    toast.success("Main config updated");
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{`${slot.proto.toUpperCase()} - ${TRANSPORT_LABEL[slot.net]} - ${SECURITY_LABEL[slot.sec]}`}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Dial address</Label>
            <Input aria-label="Dial address" value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder={row.vpnDomain || row.ip} />
          </div>
          <div className="space-y-1.5">
            <Label>Host</Label>
            <Input aria-label="Host" value={host} onChange={(e) => setHost(e.target.value.trim())} placeholder={address || row.vpnDomain} />
          </div>
          {tls && (
            <div className="space-y-1.5">
              <Label>SNI</Label>
              <Input aria-label="SNI" value={sni} onChange={(e) => setSni(e.target.value.trim())} placeholder={host || address || row.vpnDomain} />
            </div>
          )}
          {builtinSpiderPaths(slot.proto, slot.net).map(({ mode, path }) => (
            <div key={mode || path} className="space-y-1.5">
              <Label htmlFor={`builtin-spider-${mode || "path"}`}>{slot.net === "grpc" ? "Service name" : "Transport path"}{mode ? ` · ${mode}` : ""}</Label>
              <Input id={`builtin-spider-${mode || "path"}`} aria-label={`Managed transport path${mode ? ` ${mode}` : ""}`} className="font-mono bg-muted/40" value={path} readOnly />
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type RealityState = { dests?: { port: number; dest: string; serverNames: string[] }[]; fingerprint?: string; spiderX?: string; xver?: number; maxTimeDiff?: number; forwardToDest?: boolean };

function RealityDialog({ row, slot, onClose }: { row: NodeRow; slot: Slot; onClose: () => void }) {
  const net = slotNet(slot);
  const own = getOwnSlotOpts(row.id, "vless", net, "tls");
  const [address, setAddress] = useState(getSlotDomain(row.id, "vless", net, "tls"));
  const [host, setHost] = useState(own.host ?? "");
  const [fingerprint, setFingerprint] = useState("chrome");
  const [spiderX, setSpiderX] = useState("");
  const [xver, setXver] = useState(0);
  const [maxTimeDiff, setMaxTimeDiff] = useState(0);
  const [dest, setDest] = useState("");
  const [names, setNames] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    void fetch("/api/panel/reality", { credentials: "include" })
      .then((r) => r.json())
      .then((j: { keys?: RealityState }) => {
        if (!alive) return;
        setLoaded(true);
        setFingerprint(j.keys?.fingerprint || "chrome");
        setSpiderX(j.keys?.spiderX || "");
        setXver(j.keys?.xver || 0);
        setMaxTimeDiff(j.keys?.maxTimeDiff || 0);
        const d = j.keys?.dests?.find((x) => x.port === 443);
        if (d) { setDest(d.dest); setNames(d.serverNames.join(", ")); }
      })
      .catch(() => { if (alive) toast.error("REALITY settings could not be loaded. Close and reopen this editor before saving."); });
    return () => { alive = false; };
  }, []);
  const save = async () => {
    setSaving(true);
    const serverNames = names.split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const r = await fetch("/api/panel/reality", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(dest.trim() ? { fingerprint, xver, maxTimeDiff, dests: [{ port: 443, dest: dest.trim(), serverNames }], forwardToDest: true, push: true } : { fingerprint, xver, maxTimeDiff, dests: [], forwardToDest: false, push: true }),
    }).then((x) => x.json()).catch(() => ({ ok: false })) as { ok?: boolean; error?: string };
    setSaving(false);
    if (!r.ok) { toast.error(r.error || "Save failed"); return; }
    setSlotDomain(row.id, "vless", net, "tls", address);
    setSlotOpts(row.id, "vless", net, "tls", { ...own, host });
    bump();
    syncPolicyToNodes(row.id);
    void syncFleetToAgent();
    toast.success("REALITY settings saved");
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>REALITY · {row.id}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Dial address · {row.id}</Label>
            <Input aria-label="REALITY dial address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder={row.vpnDomain || row.ip} />
          </div>
          <div className="space-y-1.5">
            <Label>Host · {row.id}</Label>
            <Input aria-label="REALITY host" value={host} onChange={(e) => setHost(e.target.value)} placeholder={row.vpnDomain} />
          </div>
          <h3 className="border-t border-border pt-4 text-sm font-semibold sm:col-span-2">Camouflage · all nodes</h3>
          <div className="space-y-1.5">
            <Label>Dest (host:port)</Label>
            <Input aria-label="REALITY dest" value={dest} onChange={(e) => setDest(e.target.value.trim())} placeholder="blank = node's own site" />
          </div>
          <div className="space-y-1.5">
            <Label>Server names (SNI)</Label>
            <Input aria-label="REALITY server names" value={names} onChange={(e) => setNames(e.target.value)} placeholder="www.cloudflare.com" />
          </div>
          <div className="space-y-1.5"><Label>Fingerprint</Label><Select value={fingerprint} onValueChange={setFingerprint}><SelectTrigger aria-label="REALITY fingerprint"><SelectValue /></SelectTrigger><SelectContent>{FINGERPRINTS.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1.5"><Label htmlFor="reality-spider-path">Spider path</Label><Input id="reality-spider-path" aria-label="REALITY spider path" className="font-mono bg-muted/40" value={net === "reality-tcp" ? realityTcpSpiderPath(spiderX) : spiderX} readOnly placeholder={loaded ? "Not set" : "Loading…"} /></div>
          <div className="space-y-1.5"><Label>PROXY protocol version</Label><Select value={String(xver)} onValueChange={(v) => setXver(Number(v))}><SelectTrigger aria-label="PROXY protocol version"><SelectValue /></SelectTrigger><SelectContent>{[0, 1, 2].map((v) => <SelectItem key={v} value={String(v)}>{v === 0 ? "Off" : `Version ${v}`}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1.5"><Label>Maximum time difference (ms)</Label><Input aria-label="Maximum time difference" type="number" min={0} value={maxTimeDiff} onChange={(e) => setMaxTimeDiff(Number(e.target.value))} /></div>
          <p className="text-xs text-muted-foreground sm:col-span-2">Keys and short IDs are not changed here. The dest must support TLS 1.3. For a per-node REALITY setup, add a custom REALITY config on that node.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} disabled={saving || !loaded}>{saving ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
