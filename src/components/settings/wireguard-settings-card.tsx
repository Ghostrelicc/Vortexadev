import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, RefreshCw, ShieldHalf } from "lucide-react";
import { toast } from "@/lib/toast";
import { api, type WireguardSettings } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberField } from "@/components/ui/number-field";
import { SectionCard } from "@/components/patterns/section-card";
import { WgClientOptionsFields } from "@/components/accounts/wg-client-options";
import { WG_DEFAULTS, WG_MTU_MAX, WG_MTU_MIN, compactWgOptions, wgSettingsError } from "@/lib/wg-options";

const OBF_KEYS = ["awgS1", "awgS2", "awgH1", "awgH2", "awgH3", "awgH4"] as const;
type ObfKey = (typeof OBF_KEYS)[number];

function num(raw: string): number | undefined {
  if (!raw.trim()) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function randomInt(lo: number, hi: number) {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return lo + (buf[0] % (hi - lo + 1));
}

/** Random S1/S2/H1-H4 that satisfy AmneziaWG's rules. */
function randomObfuscation(): Pick<WireguardSettings, ObfKey> {
  const s1 = randomInt(15, 120);
  let s2 = randomInt(15, 120);
  if (s1 + 56 === s2) s2 += 1;
  const hs = new Set<number>();
  while (hs.size < 4) hs.add(randomInt(5, 2147483647));
  const [h1, h2, h3, h4] = [...hs];
  return { awgS1: s1, awgS2: s2, awgH1: h1, awgH2: h2, awgH3: h3, awgH4: h4 };
}

/** Settings → WireGuard: ports, server MTU, AmneziaWG obfuscation, client defaults. */
export function WireguardSettingsCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["routing", "wireguard"], queryFn: () => api.nodes.getWireguard() });
  const [f, setF] = useState<Partial<WireguardSettings>>({});
  useEffect(() => {
    if (q.data) setF(q.data);
  }, [q.data]);

  const error = wgSettingsError(f);
  const save = useMutation({
    mutationFn: () => {
      const obf = Object.fromEntries(OBF_KEYS.map((k) => [k, f[k] ?? null]));
      return api.nodes.saveWireguard({
        ...compactWgOptions(f),
        wgPort: f.wgPort ?? WG_DEFAULTS.wgPort,
        awgPort: f.awgPort ?? WG_DEFAULTS.awgPort,
        serverMtu: f.serverMtu ?? WG_DEFAULTS.serverMtu,
        ...obf,
      });
    },
    onSuccess: (saved) => {
      qc.setQueryData(["routing", "wireguard"], saved);
      qc.invalidateQueries({ queryKey: ["accounts"] });
      toast.success("WireGuard settings saved", {
        description: "Servers apply them within a few seconds. Customers re-download their config after a port change.",
       important: true });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  });

  const obfOn = OBF_KEYS.some((k) => f[k] !== undefined && f[k] !== null);

  return (
    <>
      <SectionCard icon={KeyRound} title="Server ports & MTU">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="wg-port">WireGuard UDP port</Label>
            <NumberField
              id="wg-port"
              min={1}
              max={65535}
              placeholder="51820"
              value={f.wgPort ?? ""}
              onChange={(e) => setF({ ...f, wgPort: num(e.target.value) })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="awg-port">AmneziaWG UDP port</Label>
            <NumberField
              id="awg-port"
              min={1}
              max={65535}
              placeholder="51821"
              value={f.awgPort ?? ""}
              onChange={(e) => setF({ ...f, awgPort: num(e.target.value) })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="wg-server-mtu">Server MTU</Label>
            <NumberField
              id="wg-server-mtu"
              min={WG_MTU_MIN}
              max={WG_MTU_MAX}
              placeholder="1420"
              value={f.serverMtu ?? ""}
              onChange={(e) => setF({ ...f, serverMtu: num(e.target.value) })}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Every server with WireGuard or AmneziaWG switches to these ports and opens them in its firewall.
          If your cloud provider has its own firewall, open the new UDP ports there too.
        </p>
      </SectionCard>

      <SectionCard
        icon={ShieldHalf}
        title="AmneziaWG obfuscation"
        meta={
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setF({ ...f, ...randomObfuscation() })}>
              <RefreshCw className="mr-1 h-3.5 w-3.5" /> Randomize
            </Button>
            {obfOn && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setF({ ...f, ...Object.fromEntries(OBF_KEYS.map((k) => [k, undefined])) })}
              >
                Use server values
              </Button>
            )}
          </div>
        }
      >
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {OBF_KEYS.map((k) => (
            <div key={k} className="space-y-1.5">
              <Label htmlFor={`obf-${k}`}>{k.replace("awg", "")}</Label>
              <NumberField
                id={`obf-${k}`}
                min={k.startsWith("awgS") ? 0 : 5}
                placeholder="server"
                value={f[k] ?? ""}
                onChange={(e) => setF({ ...f, [k]: num(e.target.value) })}
              />
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          {obfOn
            ? "All servers will use these values. Every AmneziaWG customer must re-import their config after you change them."
            : "Empty: each server keeps the random values it made at install."}
        </p>
      </SectionCard>

      <SectionCard icon={KeyRound} title="Default customer settings">
        <WgClientOptionsFields
          kind="awg"
          idPrefix="wg-default"
          value={f}
          onChange={(v) => setF({ ...f, ...v })}
          defaults={WG_DEFAULTS}
        />
        <p className="text-xs text-muted-foreground">
          Used for every account that leaves its own setting empty. Jc / Jmin / Jmax only apply to AmneziaWG.
        </p>
      </SectionCard>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => save.mutate()} disabled={save.isPending || q.isLoading || !!error}>
          {save.isPending ? "Saving…" : "Save WireGuard settings"}
        </Button>
        {error && <span className="text-xs text-destructive">{error}</span>}
      </div>
    </>
  );
}
