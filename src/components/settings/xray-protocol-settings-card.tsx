import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { toast } from "@/lib/toast";
import { SectionCard } from "@/components/patterns/section-card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { kvGetStatus, kvPut } from "@/lib/panel-kv";
import { syncPolicyToNodes } from "@/lib/nodes-store";
import { syncFleetToAgent } from "@/lib/fleet-sub-sync";
import {
  DEFAULT_GLOBAL_XRAY_SETTINGS,
  GLOBAL_CURVE_OPTIONS,
  GLOBAL_FINGERPRINTS,
  GLOBAL_SNIFF_PROTOCOLS,
  GLOBAL_XRAY_SETTINGS_KEY,
  cleanGlobalXraySettings,
  cleanTestseed,
  setCachedGlobalXraySettings,
  type GlobalXraySettings,
  type TrafficShape,
} from "@/lib/global-xray-settings";

const lines = (values: string[]) => values.join("\n");
const parseLines = (value: string) => value.split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean);

function ShapeFields({ label, value, onChange }: {
  label: string;
  value: TrafficShape | null;
  onChange: (next: TrafficShape | null) => void;
}) {
  const enabled = value !== null;
  const row = value ?? { afterBytes: 1048576, bytesPerSec: 1048576, burstBytesPerSec: 2097152 };
  const set = (patch: Partial<TrafficShape>) => onChange({ ...row, ...patch });
  return (
    <div className="space-y-2 rounded-lg border border-border/60 bg-background/50 p-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <Checkbox checked={enabled} onCheckedChange={(checked) => onChange(checked ? row : null)} />
        {label}
      </label>
      {enabled && (
        <div className="grid gap-2 sm:grid-cols-3">
          {([
            ["afterBytes", "After bytes", 0, 1_000_000_000_000],
            ["bytesPerSec", "Bytes / sec", 1, 100_000_000_000],
            ["burstBytesPerSec", "Burst / sec", 1, 100_000_000_000],
          ] as const).map(([key, text, min, max]) => (
            <label key={key} className="space-y-1 text-xs font-medium text-muted-foreground">
              <span>{text}</span>
              <Input type="number" min={min} max={max} value={row[key]}
                onChange={(event) => set({ [key]: Math.max(min, Math.min(max, Number(event.target.value) || 0)) } as Partial<TrafficShape>)}
                className="bg-background font-mono" />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export function XrayProtocolSettingsCard() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["global-xray-settings"],
    queryFn: async () => {
      const result = await kvGetStatus<unknown>(GLOBAL_XRAY_SETTINGS_KEY);
      return { ...result, value: result.value ? cleanGlobalXraySettings(result.value) : null };
    },
  });
  const [draft, setDraft] = useState<GlobalXraySettings | null>(null);
  const [customJson, setCustomJson] = useState("[]");
  const [customError, setCustomError] = useState("");
  const [seed, setSeed] = useState<string[]>(["", "", "", ""]);

  useEffect(() => {
    if (!query.data) return;
    const next = query.data.value ?? cleanGlobalXraySettings({});
    setDraft(next);
    setCachedGlobalXraySettings(query.data.value ?? null);
    setCustomJson(JSON.stringify(next.sockoptCustom, null, 2));
    setSeed([0, 1, 2, 3].map((index) => next.vlessTestseed[index] !== undefined ? String(next.vlessTestseed[index]) : ""));
  }, [query.data]);

  const save = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error("Settings are still loading");
      let custom = draft.sockoptCustom;
      try {
        const parsed = JSON.parse(customJson || "[]");
        if (!Array.isArray(parsed)) throw new Error("Custom sockopt must be a JSON array");
        const cleaned = cleanGlobalXraySettings({ ...draft, sockoptCustom: parsed });
        if (parsed.length && !cleaned.sockoptCustom.length) throw new Error("Each custom sockopt needs level, opt, type and value");
        custom = cleaned.sockoptCustom;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid custom sockopt JSON";
        setCustomError(message);
        throw new Error(message);
      }
      setCustomError("");
      const parsedSeed = seed.map((entry) => (entry.trim() === "" ? 0 : Number(entry)));
      const cleaned = cleanGlobalXraySettings({ ...draft, vlessTestseed: parsedSeed, sockoptCustom: custom });
      if (parsedSeed.some((entry) => entry !== 0) && !cleaned.vlessTestseed.length) {
        throw new Error("testseed needs four whole numbers with the 2nd and 4th above zero");
      }
      if (!(await kvPut(GLOBAL_XRAY_SETTINGS_KEY, cleaned))) throw new Error("Could not save the protocol settings");
      setCachedGlobalXraySettings(cleaned);
      syncPolicyToNodes();
      void syncFleetToAgent();
      return cleaned;
    },
    onSuccess: async (cleaned) => {
      qc.setQueryData(["global-xray-settings"], { reachable: true, value: cleaned });
      toast.success("Xray protocol settings saved and pushed to every node", { important: true });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const set = <K extends keyof GlobalXraySettings>(key: K, value: GlobalXraySettings[K]) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  const toggleList = <K extends "sniffingDest" | "tlsCurvePreferences">(key: K, item: string, on: boolean) => {
    if (!draft) return;
    const current = draft[key] as string[];
    const next = on ? [...new Set([...current, item])] : current.filter((value) => value !== item);
    set(key, next as GlobalXraySettings[K]);
  };

  return (
    <SectionCard
      title="Xray protocol defaults"
      meta={draft && (
        <Button type="button" size="sm" variant="ghost" className="gap-1"
          onClick={() => {
            const defaults = cleanGlobalXraySettings({});
            setDraft(defaults);
            setCustomJson("[]");
            setCustomError("");
            setSeed(["", "", "", ""]);
          }}>
          <RotateCcw className="h-3.5 w-3.5" /> Reset defaults
        </Button>
      )}
    >
      {query.isPending && <p className="text-sm text-muted-foreground">Loading protocol defaults…</p>}
      {query.isError && <Button variant="outline" onClick={() => void query.refetch()}>Retry protocol settings</Button>}
      {draft && (
        <div className="space-y-5">
          <p className="text-xs text-muted-foreground">
            Applied by every node to built-in Xray listeners and as defaults for custom connection profiles.
            Per-profile settings override these values. Saving pushes the policy to all nodes.
          </p>

          <section className="space-y-3 rounded-xl border border-border/70 bg-muted/10 p-4">
            <h3 className="text-sm font-semibold">Sniffing</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="space-y-1.5 text-xs font-medium">
                <span>Mode</span>
                <Select value={draft.sniffingMode} onValueChange={(value) => set("sniffingMode", value as GlobalXraySettings["sniffingMode"])}>
                  <SelectTrigger aria-label="Global sniffing mode" className="bg-background"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto (when routing needs it)</SelectItem>
                    <SelectItem value="on">On (force sniffing)</SelectItem>
                    <SelectItem value="off">Off</SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-muted-foreground">Destination override</legend>
              <div className="flex flex-wrap gap-3">
                {GLOBAL_SNIFF_PROTOCOLS.map((protocol) => (
                  <label key={protocol} className="flex items-center gap-2 rounded-md border border-border/60 bg-background/50 px-3 py-1.5 text-sm">
                    <Checkbox checked={draft.sniffingDest.includes(protocol)}
                      onCheckedChange={(checked) => toggleList("sniffingDest", protocol, checked === true)} />
                    {protocol}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.sniffingMetadataOnly} onCheckedChange={(checked) => set("sniffingMetadataOnly", checked === true)} />
                Metadata only
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.sniffingRouteOnly} onCheckedChange={(checked) => set("sniffingRouteOnly", checked === true)} />
                Route only
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1.5 text-xs font-medium">
                <span>Domains excluded</span>
                <Textarea rows={3} className="font-mono text-xs" placeholder={"courier.push.apple.com\nregexp:.*\\.local"}
                  value={lines(draft.sniffingDomainsExcluded)}
                  onChange={(event) => set("sniffingDomainsExcluded", parseLines(event.target.value))} />
              </label>
              <label className="space-y-1.5 text-xs font-medium">
                <span>IPs excluded</span>
                <Textarea rows={3} className="font-mono text-xs" placeholder={"192.168.1.0/24\n2001:db8::/32"}
                  value={lines(draft.sniffingIpsExcluded)}
                  onChange={(event) => set("sniffingIpsExcluded", parseLines(event.target.value))} />
              </label>
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-border/70 bg-muted/10 p-4">
            <h3 className="text-sm font-semibold">VLESS flow &amp; post-quantum test seed</h3>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.vlessVision} onCheckedChange={(checked) => set("vlessVision", checked === true)} />
                Allow XTLS Vision on raw TCP TLS / REALITY
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.vlessDisableFlow} onCheckedChange={(checked) => set("vlessDisableFlow", checked === true)} />
                Disable flow everywhere (links and node inbounds)
              </label>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">VLESS testseed (four integers, 2nd and 4th above zero)</Label>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {seed.map((value, index) => (
                  <Input key={index} aria-label={`testseed ${index + 1}`} type="number" min={0} className="font-mono"
                    placeholder={index % 2 === 0 ? "0" : "1"} value={value}
                    onChange={(event) => setSeed((current) => current.map((entry, i) => (i === index ? event.target.value : entry)))} />
                ))}
              </div>
              {seed.some((entry) => entry.trim() !== "") && !cleanTestseed(seed.map((entry) => (entry.trim() === "" ? 0 : Number(entry)))).length && (
                <p className="text-xs text-destructive">Enter four whole numbers with the 2nd and 4th above zero, or clear all four.</p>
              )}
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-border/70 bg-muted/10 p-4">
            <h3 className="text-sm font-semibold">TLS defaults</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1.5 text-xs font-medium">
                <span>Minimum version</span>
                <Select value={draft.tlsMinVersion} onValueChange={(value) => set("tlsMinVersion", value as GlobalXraySettings["tlsMinVersion"])}>
                  <SelectTrigger aria-label="Global minimum TLS"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1.2">TLS 1.2</SelectItem>
                    <SelectItem value="1.3">TLS 1.3</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label className="space-y-1.5 text-xs font-medium">
                <span>Maximum version</span>
                <Select value={draft.tlsMaxVersion} onValueChange={(value) => set("tlsMaxVersion", value as GlobalXraySettings["tlsMaxVersion"])}>
                  <SelectTrigger aria-label="Global maximum TLS"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1.2">TLS 1.2</SelectItem>
                    <SelectItem value="1.3">TLS 1.3</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label className="space-y-1.5 text-xs font-medium sm:col-span-2">
                <span>Cipher suites (colon separated, empty = Xray default)</span>
                <Input className="font-mono" value={draft.tlsCipherSuites} placeholder="TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384:..."
                  onChange={(event) => set("tlsCipherSuites", event.target.value.trim())} />
              </label>
              <label className="space-y-1.5 text-xs font-medium sm:col-span-2">
                <span>Master key log path (SSLKEYLOGFILE on the node)</span>
                <Input className="font-mono" value={draft.tlsMasterKeyLog} placeholder="/var/log/xray/tls.keys"
                  onChange={(event) => set("tlsMasterKeyLog", event.target.value.trim())} />
              </label>
              <label className="space-y-1.5 text-xs font-medium sm:col-span-2">
                <span>Client default fingerprint</span>
                <Select value={draft.fingerprint} onValueChange={(value) => set("fingerprint", value)}>
                  <SelectTrigger aria-label="Global client fingerprint"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {GLOBAL_FINGERPRINTS.map((fp) => <SelectItem key={fp} value={fp}>{fp}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
              <label className="space-y-1.5 text-xs font-medium sm:col-span-2">
                <span>Client certificate pin (SHA-256 hex, comma separated)</span>
                <Input className="font-mono" value={draft.tlsCertificatePin} placeholder="64-char hex or base64, up to eight"
                  onChange={(event) => set("tlsCertificatePin", event.target.value.trim())} />
              </label>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-muted-foreground">Curve preferences (empty = Xray default)</legend>
              <div className="flex flex-wrap gap-3">
                {GLOBAL_CURVE_OPTIONS.map((curve) => (
                  <label key={curve} className="flex items-center gap-2 rounded-md border border-border/60 bg-background/50 px-3 py-1.5 text-sm">
                    <Checkbox checked={draft.tlsCurvePreferences.includes(curve)}
                      onCheckedChange={(checked) => toggleList("tlsCurvePreferences", curve, checked === true)} />
                    {curve}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.tlsSessionResumption} onCheckedChange={(checked) => set("tlsSessionResumption", checked === true)} />
                Session resumption
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.tlsRejectUnknownSni} onCheckedChange={(checked) => set("tlsRejectUnknownSni", checked === true)} />
                Reject unknown SNI
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.tlsDisableSystemRoot} onCheckedChange={(checked) => set("tlsDisableSystemRoot", checked === true)} />
                Client ignores system root CAs
              </label>
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-border/70 bg-muted/10 p-4">
            <h3 className="text-sm font-semibold">REALITY defaults</h3>
            <label className="space-y-1.5 text-xs font-medium">
              <span>Master key log path</span>
              <Input className="font-mono" value={draft.realityMasterKeyLog} placeholder="/var/log/xray/reality.keys"
                onChange={(event) => set("realityMasterKeyLog", event.target.value.trim())} />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <ShapeFields label="Limit fallback upload" value={draft.realityFallbackUpload} onChange={(value) => set("realityFallbackUpload", value)} />
              <ShapeFields label="Limit fallback download" value={draft.realityFallbackDownload} onChange={(value) => set("realityFallbackDownload", value)} />
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-border/70 bg-muted/10 p-4">
            <h3 className="text-sm font-semibold">Inbound socket defaults</h3>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.sockoptTcpFastOpen} onCheckedChange={(checked) => set("sockoptTcpFastOpen", checked === true)} />
                TCP Fast Open
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.sockoptTcpNoDelay} onCheckedChange={(checked) => set("sockoptTcpNoDelay", checked === true)} />
                TCP no-delay
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={draft.sockoptTcpMptcp} onCheckedChange={(checked) => set("sockoptTcpMptcp", checked === true)} />
                Multipath TCP
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="space-y-1.5 text-xs font-medium">
                <span>TCP congestion</span>
                <Input className="font-mono" value={draft.sockoptTcpCongestion} placeholder="bbr"
                  onChange={(event) => set("sockoptTcpCongestion", event.target.value.trim().toLowerCase())} />
              </label>
              <label className="space-y-1.5 text-xs font-medium">
                <span>Keepalive idle (s)</span>
                <Input type="number" min={-1} max={86400} className="font-mono" value={draft.sockoptTcpKeepAliveIdle}
                  onChange={(event) => set("sockoptTcpKeepAliveIdle", Number(event.target.value) || 0)} />
              </label>
              <label className="space-y-1.5 text-xs font-medium">
                <span>Keepalive interval (s)</span>
                <Input type="number" min={-1} max={86400} className="font-mono" value={draft.sockoptTcpKeepAliveInterval}
                  onChange={(event) => set("sockoptTcpKeepAliveInterval", Number(event.target.value) || 0)} />
              </label>
              {([
                ["sockoptTcpUserTimeout", "User timeout (ms)", 0, 3_600_000],
                ["sockoptTcpWindowClamp", "Window clamp", 0, 1_048_576],
                ["sockoptTcpMaxSeg", "TCP max segment", 536, 8960],
                ["sockoptMark", "SO_MARK", 0, 2_147_483_647],
              ] as const).map(([key, label, min, max]) => (
                <label key={key} className="space-y-1.5 text-xs font-medium">
                  <span>{label}</span>
                  <Input type="number" min={min} max={max} className="font-mono" placeholder="Default"
                    value={draft[key] ?? ""} onChange={(event) => set(key, event.target.value === "" ? null : Number(event.target.value))} />
                </label>
              ))}
              <label className="space-y-1.5 text-xs font-medium">
                <span>TPROXY</span>
                <Select value={draft.sockoptTproxy} onValueChange={(value) => set("sockoptTproxy", value as GlobalXraySettings["sockoptTproxy"])}>
                  <SelectTrigger aria-label="Global TPROXY mode"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="off">Off</SelectItem>
                    <SelectItem value="redirect">Redirect</SelectItem>
                    <SelectItem value="tproxy">TPROXY</SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
            <label className="block space-y-1.5 text-xs font-medium">
              <span>Custom sockopt entries (JSON array of {"{system?, network?, type, level, opt, value}"})</span>
              <Textarea rows={4} className="font-mono text-xs" spellCheck={false} value={customJson}
                onChange={(event) => { setCustomJson(event.target.value); setCustomError(""); }} />
              {customError && <span className="text-destructive">{customError}</span>}
            </label>
          </section>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => save.mutate()} disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save and push to nodes"}
            </Button>
            <Button variant="outline" onClick={() => {
              const defaults = DEFAULT_GLOBAL_XRAY_SETTINGS;
              setDraft(cleanGlobalXraySettings({}));
              setCustomJson(JSON.stringify(defaults.sockoptCustom));
              setSeed(["", "", "", ""]);
            }} disabled={save.isPending}>Reset form</Button>
          </div>
        </div>
      )}
    </SectionCard>
  );
}
