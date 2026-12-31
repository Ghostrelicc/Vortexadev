import { useEffect, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layers, Pencil } from "lucide-react";
import { toast } from "@/lib/toast";
import { SectionCard } from "@/components/patterns/section-card";
import { Badge } from "@/components/ui/badge";
import { ProtocolBadge } from "@/components/ui/protocol-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { builtinSpiderPaths, nodeBuiltins, type BuiltinConfig } from "@/lib/node-builtins";
import { realityTcpSpiderPath, FINGERPRINTS, GLOBAL_CONFIG_SCOPE, SECURITY_LABEL, TRANSPORT_LABEL } from "@/lib/node-configs";
import { getOwnSlotOpts, getSlotDomain, getSlotOpts, ownBuiltinListener, ownSlotDomain, saveBuiltinSlot, type Proto, type Transport } from "@/lib/node-proto-roots-store";
import { builtinListenerFields } from "@/lib/builtin-listeners";
import { syncPolicyToNodes, useNodes, type NodeRow } from "@/lib/nodes-store";
import { syncFleetToAgent } from "@/lib/fleet-sub-sync";
import { req } from "@/lib/api";
import { cleanNodeReality } from "@/lib/reality-link";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ProfileCertificate } from "@/components/profile-certificate";
import { XraySettingControls } from "@/components/xray-setting-controls";
import { parseTransportObjects, type TransportObjects } from "@/lib/xray-transport-options";

type Slot = { proto: string; net: BuiltinConfig["net"]; sec: BuiltinConfig["sec"]; ports: number[] };

let tick = 0;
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

export function BuiltinConfigsCard({ row, global = false }: { row: NodeRow; global?: boolean }) {
  useSyncExternalStore(subscribe, () => tick, () => 0);
  const [editing, setEditing] = useState<Slot | null>(null);
  const [realityEdit, setRealityEdit] = useState<Slot | null>(null);
  const { data } = useQuery({
    queryKey: ["reality-nodes"],
    queryFn: () => req<Record<string, unknown>>("/reality/nodes"),
    staleTime: 15_000,
  });
  const facts = cleanNodeReality(data?.[row.uuid] ?? data?.[row.id]);
  const fleet = useNodes();
  const scope = global ? GLOBAL_CONFIG_SCOPE : row.id;
  const slots = groupSlots((global ? fleet : [row]).flatMap((node) =>
    nodeBuiltins(node.isMaster && !node.protocols?.length ? { ...node, protocols: ["xray"] } : node,
      cleanNodeReality(data?.[node.uuid] ?? data?.[node.id]))));
  if (!slots.length) return null;
  const protos = [...new Set(slots.map((s) => s.proto))];

  return (
    <SectionCard icon={Layers} title={global ? "Default profiles for all nodes" : "Default profiles"} meta={<Badge variant="outline">{global ? "Fleet defaults" : "Editable on this node"}</Badge>}>
      <div className="space-y-4">
        {protos.map((p) => (
          <div key={p} className="space-y-1.5">
            <div className="flex items-center gap-2">
              <ProtocolBadge protocol={p} size="sm" />
            </div>
            <div className="grid gap-2 xl:grid-cols-2">
              {slots.filter((s) => s.proto === p).map((s) => {
                const address = getSlotDomain(scope, s.proto as Proto, slotNet(s), slotSec(s));
                const own = getSlotOpts(scope, s.proto as Proto, slotNet(s), slotSec(s));
                const directAddress = !global && s.net === "tcp" && !own.host ? facts?.directAddress : undefined;
                return (
                  <div key={`${s.proto}-${s.net}-${s.sec}`} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-background/45 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold">{`${s.proto.toUpperCase()} - ${TRANSPORT_LABEL[s.net]} - ${SECURITY_LABEL[s.sec]}`}</div>
                      <div className="truncate font-mono text-xs text-muted-foreground">
                        {address || (global ? "Each node’s VPN domain" : directAddress || row.vpnDomain || row.ip)} · :{s.ports.join(", ")}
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
      {realityEdit && <RealityDialog row={row} global={global} slot={realityEdit} onClose={() => setRealityEdit(null)} />}
      {editing && <BuiltinDialog row={row} global={global} slot={editing} onClose={() => setEditing(null)} />}
    </SectionCard>
  );
}

function BuiltinDialog({ row, slot, global, onClose }: { row: NodeRow; slot: Slot; global: boolean; onClose: () => void }) {
  const scope = global ? GLOBAL_CONFIG_SCOPE : row.id;
  const proto = slot.proto as Proto;
  const net = slotNet(slot);
  const sec = slotSec(slot);
  const own = getOwnSlotOpts(scope, proto, net, sec);
  const inherited = getOwnSlotOpts(GLOBAL_CONFIG_SCOPE, proto, net, sec);
  const [address, setAddress] = useState(ownSlotDomain(scope, proto, net, sec));
  const [host, setHost] = useState(own.host ?? "");
  const [sni, setSni] = useState(own.sni ?? "");
  const [fingerprint, setFingerprint] = useState(own.fingerprint ?? "");
  const [alpn, setAlpn] = useState(own.alpn ?? "");
  const [vmessCipher, setVmessCipher] = useState(own.vmessCipher ?? "");
  const listenerNet = net === "ws" || net === "xhttp" ? net : undefined;
  const listenerFields = listenerNet ? Object.entries(builtinListenerFields[listenerNet]) : [];
  const [listener, setListener] = useState(() => listenerNet ? ownBuiltinListener(scope, proto, listenerNet) : {});
  const inheritedListener = !global && listenerNet ? ownBuiltinListener(GLOBAL_CONFIG_SCOPE, proto, listenerNet) : {};
  const invalidListener = listenerFields.some(([key, { min, max }]) =>
    key in listener && (!Number.isInteger(listener[key]) || listener[key] < min || listener[key] > max));
  const [raw, setRaw] = useState(() => JSON.stringify(own.clientOptions ?? {}, null, 2));
  const [jsonError, setJsonError] = useState("");
  const [options, setOptions] = useState<TransportObjects>(own.clientOptions ?? {});
  const tls = slot.sec === "tls";
  const editOptions = (text: string) => {
    setRaw(text);
    try {
      const next = parseTransportObjects(JSON.parse(text || "{}"), slot.net);
      if (next.inbound || next.shared) throw new Error("Built-in profiles accept client settings here.");
      if (!tls && next.outbound?.tlsSettings) throw new Error("TLS controls require a TLS profile.");
      setOptions(next);
      setJsonError("");
    } catch (error) {
      setJsonError(error instanceof SyntaxError ? "Enter valid JSON." : String((error as Error).message));
    }
  };
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const ok = await saveBuiltinSlot(scope, proto, net, sec, address, {
      ...own, sni: tls ? sni : "", host, fingerprint, alpn, vmessCipher,
      clientOptions: Object.keys(options.outbound ?? {}).length ? options : undefined,
    }, listenerNet ? listener : undefined);
    setSaving(false);
    if (!ok) {
      toast.error("Could not save all changes. Try again.");
      return;
    }
    syncPolicyToNodes(global ? undefined : row.id);
    void syncFleetToAgent(undefined, { force: true });
    toast.success(global ? "Fleet defaults saved" : "Node overrides saved", { important: true });
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{`${slot.proto.toUpperCase()} - ${TRANSPORT_LABEL[slot.net]} - ${SECURITY_LABEL[slot.sec]}`}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Dial address</Label>
            <Input aria-label="Dial address" value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder={global ? "Each node’s VPN domain" : getSlotDomain(GLOBAL_CONFIG_SCOPE, proto, net, sec) || row.vpnDomain || row.ip} />
          </div>
          <div className="space-y-1.5">
            <Label>Host</Label>
            <Input aria-label="Host" value={host} onChange={(e) => setHost(e.target.value.trim())} placeholder={(!global && inherited.host) || address || "Default host"} />
          </div>
          {tls && (
            <div className="space-y-1.5">
              <Label>SNI</Label>
              <Input aria-label="SNI" value={sni} onChange={(e) => setSni(e.target.value.trim())} placeholder={(!global && inherited.sni) || host || address || "Default server name"} />
            </div>
          )}
          {builtinSpiderPaths(slot.proto, slot.net).map(({ mode, path }) => (
            <div key={mode || path} className="space-y-1.5">
              <Label htmlFor={`builtin-spider-${mode || "path"}`}>{slot.net === "grpc" ? "Service name" : "Transport path"}{mode ? ` · ${mode}` : ""}</Label>
              <Input id={`builtin-spider-${mode || "path"}`} aria-label={`Managed transport path${mode ? ` ${mode}` : ""}`} className="font-mono bg-muted/40" value={path} readOnly />
            </div>
          ))}
        </div>
        <details className="space-y-3 rounded-xl border bg-background/55 p-3" open={jsonError ? true : undefined}>
          <summary className="cursor-pointer text-sm font-medium">Advanced client settings</summary>
          <div className="grid gap-3 sm:grid-cols-2">
            {tls && <label className="space-y-1.5 text-sm"><span>TLS fingerprint</span>
              <select className="h-9 w-full rounded-md border bg-background px-2" value={fingerprint} onChange={(event) => setFingerprint(event.target.value)}>
                <option value="">Default</option>{FINGERPRINTS.map((value) => <option key={value}>{value}</option>)}
              </select>
            </label>}
            {tls && <label className="space-y-1.5 text-sm"><span>ALPN</span>
              <select className="h-9 w-full rounded-md border bg-background px-2" value={alpn} onChange={(event) => setAlpn(event.target.value)}>
                <option value="">Default</option>
                {(slot.net === "grpc" ? ["h2"] : slot.net === "ws" || slot.net === "httpupgrade" ? ["http/1.1"] : ["h2", "http/1.1", "h2,http/1.1"])
                  .map((value) => <option key={value}>{value}</option>)}
              </select>
            </label>}
            {proto === "vmess" && <label className="space-y-1.5 text-sm"><span>VMess cipher</span>
              <select className="h-9 w-full rounded-md border bg-background px-2" value={vmessCipher} onChange={(event) => setVmessCipher(event.target.value)}>
                <option value="">Default</option>
                {["auto", "aes-128-gcm", "chacha20-poly1305"].map((value) => <option key={value}>{value}</option>)}
              </select>
            </label>}
          </div>
          {!jsonError && <XraySettingControls transport={slot.net} security={slot.sec} clientOnly value={options}
            onChange={(value) => editOptions(JSON.stringify(value, null, 2))} />}
          <details className="space-y-2" open={jsonError ? true : undefined}>
            <summary className="cursor-pointer text-sm font-medium">Raw client JSON</summary>
            <Textarea aria-label="Built-in Xray client options" value={raw} spellCheck={false} maxLength={12_000}
              onChange={(event) => editOptions(event.target.value)} className="min-h-28 font-mono text-xs" />
            {jsonError && <p role="alert" className="text-xs text-destructive">{jsonError}</p>}
          </details>
          <p className="text-xs text-muted-foreground">Advanced client settings are included in the account’s Xray JSON. The built-in listener keeps its managed path and shared port.</p>
        </details>
        {listenerNet && <details className="rounded-xl border bg-background/55 p-3">
          <summary className="cursor-pointer text-sm font-medium">Shared listener tuning</summary>
          <p className="my-3 text-xs text-muted-foreground">
            These settings apply to this protocol’s TLS and plain profiles{listenerNet === "xhttp" ? " across all xHTTP modes" : ""}.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {listenerFields.map(([key, { label, min, max }]) => <label key={key} className="space-y-1.5 text-sm">
              <span>{label}</span>
              <Input type="number" min={min} max={max} value={listener[key] ?? ""} placeholder={String(inheritedListener[key] ?? "Default")}
                onChange={(event) => {
                  const { value, valueAsNumber } = event.currentTarget;
                  setListener((current) => {
                    const next = { ...current };
                    if (value) next[key] = valueAsNumber;
                    else delete next[key];
                    return next;
                  });
                }} />
            </label>)}
          </div>
          {invalidListener && <p role="alert" className="mt-2 text-xs text-destructive">Enter whole numbers within the allowed ranges.</p>}
        </details>}
        {tls && <ProfileCertificate node={row} global={global} hostname={sni || host} onUse={setSni} />}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} disabled={saving || !!jsonError || invalidListener}>{saving ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type RealityState = { dests?: { port: number; dest: string; serverNames: string[] }[]; fingerprint?: string; spiderX?: string; xver?: number; maxTimeDiff?: number; forwardToDest?: boolean; overrideFields?: string[] };

function RealityDialog({ row, slot, global, onClose }: { row: NodeRow; slot: Slot; global: boolean; onClose: () => void }) {
  const scope = global ? GLOBAL_CONFIG_SCOPE : row.id;
  const endpoint = "/api/panel/reality" + (global ? "" : "?node=" + encodeURIComponent(row.id));
  const net = slotNet(slot);
  const own = getOwnSlotOpts(scope, "vless", net, "tls");
  const [address, setAddress] = useState(ownSlotDomain(scope, "vless", net, "tls"));
  const [host, setHost] = useState(own.host ?? "");
  const [fingerprint, setFingerprint] = useState("chrome");
  const [spiderX, setSpiderX] = useState("");
  const [xver, setXver] = useState(0);
  const [maxTimeDiff, setMaxTimeDiff] = useState(0);
  const [dest, setDest] = useState("");
  const [names, setNames] = useState("");
  const [initial, setInitial] = useState<RealityState | null>(null);
  const [forward, setForward] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    void fetch(endpoint, { credentials: "include" })
      .then((r) => { if (!r.ok) throw new Error("load failed"); return r.json(); })
      .then((j: { keys?: RealityState }) => {
        if (!alive) return;
        if (!j.keys) throw new Error("settings missing");
        setInitial(j.keys);
        setForward(j.keys.forwardToDest === true);
        setFingerprint(j.keys?.fingerprint || "chrome");
        setSpiderX(j.keys?.spiderX || "");
        setXver(j.keys?.xver || 0);
        setMaxTimeDiff(j.keys?.maxTimeDiff || 0);
        const d = j.keys?.dests?.find((x) => x.port === 443);
        if (d) { setDest(d.dest); setNames(d.serverNames.join(", ")); }
      })
      .catch(() => { if (alive) toast.error("REALITY settings could not be loaded. Close and reopen this editor before saving."); });
    return () => { alive = false; };
  }, [endpoint]);
  const save = async (inherit = false) => {
    setSaving(true);
    const serverNames = names.split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const old = initial?.dests?.find((entry) => entry.port === 443);
    const update = {
      ...(fingerprint !== initial?.fingerprint ? { fingerprint } : {}),
      ...(xver !== (initial?.xver ?? 0) ? { xver } : {}),
      ...(maxTimeDiff !== (initial?.maxTimeDiff ?? 0) ? { maxTimeDiff } : {}),
      ...(dest.trim() !== (old?.dest ?? "") || JSON.stringify(serverNames) !== JSON.stringify(old?.serverNames ?? [])
        ? { dests: [...(initial?.dests ?? []).filter((entry) => entry.port !== 443), ...(dest.trim() ? [{ port: 443, dest: dest.trim(), serverNames }] : [])] }
        : {}),
      ...(forward !== (initial?.forwardToDest === true) ? { forwardToDest: forward } : {}),
    };
    const r = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(inherit ? { inherit: true } : update),
    }).then((x) => x.json()).catch(() => ({ ok: false })) as { ok?: boolean; error?: string };
    setSaving(false);
    if (!r.ok) { toast.error(r.error || "Save failed"); return; }
    if (!inherit && !(await saveBuiltinSlot(scope, "vless", net, "tls", address, { ...own, host }))) {
      toast.error("REALITY settings saved, but the endpoint overrides could not be saved");
      return;
    }
    syncPolicyToNodes(global ? undefined : row.id);
    void syncFleetToAgent(undefined, { force: true });
    toast.success("REALITY settings saved", { important: true });
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>REALITY · {global ? "Fleet defaults" : row.id}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Dial address</Label>
            <Input aria-label="REALITY dial address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder={global ? "Each node’s VPN domain" : getSlotDomain(GLOBAL_CONFIG_SCOPE, "vless", net, "tls") || row.vpnDomain || row.ip} />
          </div>
          <div className="space-y-1.5">
            <Label>Host</Label>
            <Input aria-label="REALITY host" value={host} onChange={(e) => setHost(e.target.value)} placeholder={global ? "Default REALITY server name" : getSlotOpts(GLOBAL_CONFIG_SCOPE, "vless", net, "tls").host || "Default REALITY server name"} />
          </div>
          <h3 className="border-t border-border pt-4 text-sm font-semibold sm:col-span-2">Camouflage · {global ? "All inheriting nodes" : "This node"}</h3>
          <div className="space-y-1.5">
            <Label>Dest (host:port)</Label>
            <Input aria-label="REALITY dest" value={dest} onChange={(e) => setDest(e.target.value.trim())} placeholder="blank = node's own site" />
          </div>
          <div className="space-y-1.5">
            <Label>Server names (SNI)</Label>
            <Input aria-label="REALITY server names" value={names} onChange={(e) => setNames(e.target.value)} placeholder="www.cloudflare.com" />
          </div>
          <div className="space-y-1.5"><Label>Fingerprint</Label><Select value={fingerprint} onValueChange={setFingerprint}><SelectTrigger aria-label="REALITY fingerprint"><SelectValue /></SelectTrigger><SelectContent>{FINGERPRINTS.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1.5"><Label htmlFor="reality-spider-path">Spider path</Label><Input id="reality-spider-path" aria-label="REALITY spider path" className="font-mono bg-muted/40" value={net === "reality-tcp" ? realityTcpSpiderPath(spiderX) : spiderX} readOnly placeholder={initial ? "Not set" : "Loading…"} /></div>
          <div className="space-y-1.5"><Label>PROXY protocol version</Label><Select value={String(xver)} onValueChange={(v) => setXver(Number(v))}><SelectTrigger aria-label="PROXY protocol version"><SelectValue /></SelectTrigger><SelectContent>{[0, 1, 2].map((v) => <SelectItem key={v} value={String(v)}>{v === 0 ? "Off" : `Version ${v}`}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1.5"><Label>Maximum time difference (ms)</Label><Input aria-label="Maximum time difference" type="number" min={0} value={maxTimeDiff} onChange={(e) => setMaxTimeDiff(Number(e.target.value))} /></div>
          <div className="flex items-center gap-3 sm:col-span-2">
            <Switch aria-label="Forward other TLS traffic to the destination" checked={forward} onCheckedChange={setForward} />
            <Label>Forward other TLS traffic to the destination</Label>
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">The destination must support TLS 1.3. Changing these settings preserves the node’s REALITY key.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {!global && initial?.overrideFields?.length ? <Button variant="outline" disabled={saving} onClick={() => void save(true)}>Restore fleet defaults</Button> : null}
          <Button onClick={() => void save()} disabled={saving || !initial}>{saving ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
