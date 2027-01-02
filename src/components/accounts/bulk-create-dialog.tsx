import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { Users2, Zap, Download, Loader2 } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberField } from "@/components/ui/number-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { FieldError, FormErrorSummary, errorRing } from "@/components/form-errors";
import { MultiNodePicker } from "@/components/accounts/multi-node-picker";
import { api, type BulkCreateJob } from "@/lib/api";
import { saveScope } from "@/lib/account-node-scope-store";

type Kind = "ssh" | "xray" | "zivpn";
const XRAY_PROTOS = ["vless", "vmess", "trojan"] as const;
const COUNT_PRESETS = [10, 50, 100, 250, 500, 1000];

/**
 * Bulk account factory — creates up to 1000 SSH / Xray / ZiVPN users from one
 * plan + limit template with random usernames and passwords. The server runs
 * it as a background job; this dialog streams the progress so the panel stays
 * responsive the whole time.
 */
export function BulkCreateDialog({
  open, onOpenChange,
}: { open: boolean; onOpenChange: (b: boolean) => void }) {
  const qc = useQueryClient();
  const { data: plans } = useQuery({ queryKey: ["plans"], queryFn: () => api.plans.list() });

  const [kind, setKind] = useState<Kind>("ssh");
  const [xrayProtos, setXrayProtos] = useState<string[]>(["vless"]);
  const [flow, setFlow] = useState("");
  const [count, setCount] = useState(100);
  const [prefix, setPrefix] = useState("user");
  const [planId, setPlanId] = useState("");
  const [ipLimit, setIpLimit] = useState(2);
  const [quotaGb, setQuotaGb] = useState(0);
  const [speedUpKbps, setSpeedUp] = useState(0);
  const [speedDnKbps, setSpeedDn] = useState(0);
  const [durationDays, setDurationDays] = useState(30);
  const [passwordMode, setPasswordMode] = useState<"random" | "fixed">("random");
  const [password, setPassword] = useState("");
  const [nodeIds, setNodeIds] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const [jobId, setJobId] = useState<string>("");
  const [job, setJob] = useState<BulkCreateJob | null>(null);
  const [starting, setStarting] = useState(false);
  const scopedRef = useRef(0);

  useEffect(() => {
    if (open) return;
    // Reset when the dialog closes so the next run starts clean.
    setJobId(""); setJob(null); setStarting(false); setErrors({}); scopedRef.current = 0;
  }, [open]);

  useEffect(() => { setNodeIds([]); setErrors({}); }, [kind]);

  const applyPlan = (id: string) => {
    setPlanId(id);
    const p = plans?.find((x) => x.id === id);
    if (!p) return;
    // ZiVPN carries no Xray-plane limits (IP / data / speed): only the
    // assignment and expiry apply, so a plan cannot reintroduce them.
    setIpLimit(kind === "zivpn" ? 0 : (p.ipLimit ?? 2));
    setQuotaGb(kind === "zivpn" ? 0 : (p.quotaGb ?? 0));
    setSpeedUp(kind === "zivpn" ? 0 : (p.speedUpKbps ?? 0));
    setSpeedDn(kind === "zivpn" ? 0 : (p.speedDnKbps ?? 0));
    setDurationDays(p.durationDays || 30);
  };

  // Live progress. Polls fast while running, stops the moment the job is done.
  useEffect(() => {
    if (!jobId) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const j = await api.accounts.bulkCreateStatus(jobId);
        if (!alive) return;
        setJob(j);
        // Assign node scope + push to nodes as accounts stream in.
        if (nodeIds.length && j.created.length > scopedRef.current) {
          const fresh = j.created.slice(scopedRef.current);
          scopedRef.current = j.created.length;
          const protoByNode: Record<string, (Kind)[]> = {};
          for (const nid of nodeIds) protoByNode[nid] = [kind];
          const scopesPersisted: Promise<unknown>[] = [];
          for (const c of fresh) {
            for (const id of c.ids) {
              scopesPersisted.push(
                saveScope({
                  accountId: id,
                  nodes: nodeIds.slice(),
                  restricted: true,
                  protocols: [kind],
                  protoByNode,
                }),
              );
            }
          }
          // Persist first, push second — the panel builds the node user set
          // from the stored scope, not from this tab's memory.
          void (async () => {
            const persisted = await Promise.all(scopesPersisted);
            if (persisted.some((ok) => !ok)) {
              qc.invalidateQueries({ queryKey: ["accounts"] });
              toast.warning("Accounts created, but some node assignments were not saved", {
                description: "The accounts are kept. Re-save their nodes once the panel connection is back.",
              });
              return;
            }
            const { syncAccountToNodes } = await import("@/lib/nodes-store");
            for (const c of fresh) {
              for (const id of c.ids) {
                syncAccountToNodes(id, { instant: true, uuid: c.uuid });
              }
            }
          })();
        }
        qc.invalidateQueries({ queryKey: ["accounts"] });
        if (j.status === "done") {
          toast.success(
            `${j.ok}/${j.total} accounts created`,
            j.errors.length ? { description: `${j.errors.length} failed · ${j.errors[0]}`, important: true } : { important: true },
          );
          return;
        }
      } catch (e) {
        if (!alive) return;
        toast.error(e instanceof Error ? e.message : "Bulk job status unavailable");
        return;
      }
      timer = setTimeout(tick, 700);
    };
    void tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [jobId]);

  const validate = () => {
    const next: Record<string, string> = {};
    if (!prefix.trim()) next.prefix = "Username prefix is required.";
    else if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(prefix.trim()))
      next.prefix = "Prefix may only use letters, numbers, dot, dash and underscore.";
    if (!count || count < 1) next.count = "Enter how many accounts to create.";
    if (count > 2000) next.count = "Maximum 2000 accounts per run.";
    if (kind === "xray" && xrayProtos.length === 0)
      next.protocols = "Pick at least one Xray protocol.";
    if (passwordMode === "fixed" && !password.trim())
      next.password = "Enter the shared password, or switch back to random.";
    if (nodeIds.length === 0) next.nodes = "Select at least one node for these users.";
    if (durationDays < 1) next.durationDays = "Duration must be at least 1 day.";
    setErrors(next);
    const missing = Object.values(next).filter(Boolean);
    if (missing.length) {
      toast.error(
        missing.length === 1 ? missing[0] : `${missing.length} fields need attention`,
        missing.length > 1 ? { description: missing.join(" · ") } : undefined,
      );
      return false;
    }
    return true;
  };

  const start = async () => {
    if (!validate()) return;
    setStarting(true);
    try {
      const res = await api.accounts.bulkCreate({
        count,
        protocol: kind,
        xrayProtocols: kind === "xray" ? xrayProtos : undefined,
        usernamePrefix: prefix.trim(),
        passwordMode,
        password: passwordMode === "fixed" ? password.trim() : undefined,
        template: {
          planId: planId || undefined,
          ipLimit, quotaGb, speedUpKbps, speedDnKbps,
          durationDays,
          transports: kind === "xray" ? ["ws"] : undefined,
          flow: kind === "xray" && xrayProtos.includes("vless") && flow ? flow : undefined,
        },
      });
      setJob({
        id: res.jobId, total: res.total, done: 0, ok: 0, status: "running",
        created: [], errors: [], startedAt: new Date().toISOString(),
      });
      setJobId(res.jobId);
      toast.success(`Creating ${res.total} accounts — running in the background`, { important: true });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not start the bulk job");
    } finally {
      setStarting(false);
    }
  };

  const pct = job && job.total ? Math.round((job.done / job.total) * 100) : 0;
  const running = !!job && job.status === "running";

  const csv = useMemo(() => {
    if (!job?.created.length) return "";
    const head = "username,password,uuid,protocols";
    const rows = job.created.map((c) => `${c.username},${c.password},${c.uuid},${c.protocols.join("|")}`);
    return [head, ...rows].join("\n");
  }, [job?.created.length]);

  const downloadCsv = () => {
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bulk-${kind}-accounts.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!running || !o) onOpenChange(o); }}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users2 className="h-4 w-4 text-primary" /> Bulk create accounts
          </DialogTitle>
          <DialogDescription>
            Generate up to 1000 users at once with random usernames and passwords, one shared plan
            and limit template, pushed to the nodes you pick.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={kind} onValueChange={(v) => setKind(v as Kind)}>
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="ssh" className="mono text-caption">SSH</TabsTrigger>
            <TabsTrigger value="xray" className="mono text-caption">Xray</TabsTrigger>
            <TabsTrigger value="zivpn" className="mono text-caption">ZiVPN</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="grid grid-cols-1 gap-4 pt-1 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label>How many accounts</Label>
            <NumberField
              min={1}
              max={2000}
              value={count}
              className={errorRing(errors.count)}
              onChange={(e) => { setCount(Math.max(1, Math.min(2000, +e.target.value || 0))); setErrors((x) => ({ ...x, count: "" })); }}
            />
            <div className="flex flex-wrap gap-1.5">
              {COUNT_PRESETS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setCount(n)}
                  className={`rounded border px-2 py-0.5 text-caption mono ${count === n ? "border-primary bg-primary/10 text-primary" : "border-border/60 text-muted-foreground hover:border-primary/40"}`}
                >
                  {n}
                </button>
              ))}
            </div>
            <FieldError message={errors.count} />
          </div>

          <div className="space-y-1.5">
            <Label>Username prefix</Label>
            <Input
              className={`mono ${errorRing(errors.prefix)}`}
              value={prefix}
              placeholder="user"
              onChange={(e) => { setPrefix(e.target.value.replace(/[^A-Za-z0-9._-]/g, "")); setErrors((x) => ({ ...x, prefix: "" })); }}
            />
            <p className="text-xs text-muted-foreground">
              Names are generated as <span className="mono">{(prefix || "user")}-a7f3k2</span> — always unique.
            </p>
            <FieldError message={errors.prefix} />
          </div>

          <div className="space-y-1.5">
            <Label>Plan (fills the limits below)</Label>
            <Select value={planId || "__none"} onValueChange={(v) => applyPlan(v === "__none" ? "" : v)}>
              <SelectTrigger><SelectValue placeholder="Custom" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">— Custom —</SelectItem>
                {plans?.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>Duration (days)</Label>
            <NumberField min={1} value={durationDays} className={errorRing(errors.durationDays)}
              onChange={(e) => { setDurationDays(Math.max(1, +e.target.value || 0)); setErrors((x) => ({ ...x, durationDays: "" })); }} />
            <FieldError message={errors.durationDays} />
          </div>

          {kind === "xray" && (
            <div className="space-y-1.5 md:col-span-2">
              <Label>Xray protocols</Label>
              <div className="flex flex-wrap gap-2">
                {XRAY_PROTOS.map((p) => {
                  const on = xrayProtos.includes(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => {
                        setXrayProtos((s) => (s.includes(p) ? s.filter((x) => x !== p) : [...s, p]));
                        setErrors((x) => ({ ...x, protocols: "" }));
                      }}
                      className={`rounded-md border px-3 py-1.5 text-xs mono ${on ? "border-primary bg-primary/10 text-primary" : "border-border/60 text-muted-foreground"}`}
                    >
                      {p}
                    </button>
                  );
                })}
              </div>
              <FieldError message={errors.protocols} />
            </div>
          )}

          {kind === "xray" && (
            <div className="space-y-1.5 md:col-span-2">
              <Label>VLESS flow</Label>
              <Select value={flow || "none"} onValueChange={(value) => setFlow(value === "none" ? "" : value)} disabled={!xrayProtos.includes("vless")}>
                <SelectTrigger aria-label="VLESS flow"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="xtls-rprx-vision">XTLS Vision</SelectItem>
                  <SelectItem value="xtls-rprx-vision-udp443">XTLS Vision (skip UDP/443)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Offered only on raw TCP TLS / REALITY profiles; transport profiles and accounts inherit this flow.
              </p>
            </div>
          )}

          {kind !== "xray" && (
            <div className="space-y-1.5 md:col-span-2">
              <Label>Passwords</Label>
              <div className="flex flex-wrap items-center gap-2">
                {(["random", "fixed"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => { setPasswordMode(m); setErrors((x) => ({ ...x, password: "" })); }}
                    className={`rounded-md border px-3 py-1.5 text-xs ${passwordMode === m ? "border-primary bg-primary/10 text-primary" : "border-border/60 text-muted-foreground"}`}
                  >
                    {m === "random" ? "Random per user" : "Same for everyone"}
                  </button>
                ))}
                {passwordMode === "fixed" && (
                  <Input
                    className={`mono max-w-[220px] ${errorRing(errors.password)}`}
                    value={password}
                    placeholder="shared password"
                    onChange={(e) => { setPassword(e.target.value); setErrors((x) => ({ ...x, password: "" })); }}
                  />
                )}
              </div>
              <FieldError message={errors.password} />
            </div>
          )}

          <div className="space-y-1.5">
            <Label>Device limit</Label>
            <NumberField min={0} value={ipLimit} onChange={(e) => setIpLimit(Math.max(0, +e.target.value || 0))} />
          </div>
          <div className="space-y-1.5">
            <Label>Traffic quota (GB · 0 = unlimited)</Label>
            <NumberField min={0} value={quotaGb} onChange={(e) => setQuotaGb(Math.max(0, +e.target.value || 0))} />
          </div>
          <div className="space-y-1.5">
            <Label>Speed down per IP (Kbps · 0 = unlimited)</Label>
            <NumberField min={0} value={speedDnKbps} onChange={(e) => setSpeedDn(Math.max(0, +e.target.value || 0))} />
          </div>
          <div className="space-y-1.5">
            <Label>Speed up per IP (Kbps · 0 = unlimited)</Label>
            <NumberField min={0} value={speedUpKbps} onChange={(e) => setSpeedUp(Math.max(0, +e.target.value || 0))} />
          </div>

          <MultiNodePicker
            kind={kind}
            value={nodeIds}
            onChange={(ids) => { setNodeIds(ids); setErrors((x) => ({ ...x, nodes: "" })); }}
          />
          <div className="md:col-span-2">
            <FieldError message={errors.nodes} />
          </div>
        </div>

        {job && (
          <div className="space-y-2 rounded-xl border border-border/60 bg-muted/20 p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="text-caption font-medium text-muted-foreground">
                {running ? "Creating…" : "Finished"}
              </span>
              <span className="mono">
                {job.done} / {job.total} · {job.ok} ok
                {job.errors.length ? ` · ${job.errors.length} failed` : ""}
              </span>
            </div>
            <Progress value={pct} className="h-2" />
            {job.created.length > 0 && (
              <div className="max-h-40 overflow-y-auto rounded-md border border-border/50 bg-background/50 p-2 text-caption mono">
                {job.created.slice(-60).map((c) => (
                  <div key={c.id} className="flex justify-between gap-3 py-0.5">
                    <span className="truncate">{c.username}</span>
                    <span className="text-muted-foreground">{c.password || c.protocols.join("/")}</span>
                  </div>
                ))}
              </div>
            )}
            {job.errors.length > 0 && (
              <p className="text-xs text-destructive">Last error: {job.errors[job.errors.length - 1]}</p>
            )}
          </div>
        )}

        <FormErrorSummary errors={errors} />

        <DialogFooter>
          {job && job.created.length > 0 && (
            <Button variant="outline" onClick={downloadCsv}>
              <Download className="mr-1 h-4 w-4" /> Download CSV
            </Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={running}>
            {job && !running ? "Close" : "Cancel"}
          </Button>
          <Button onClick={start} disabled={starting || running}>
            {starting || running
              ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" /> Working…</>
              : <><Zap className="mr-1 h-4 w-4" /> Create {count} accounts</>}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
