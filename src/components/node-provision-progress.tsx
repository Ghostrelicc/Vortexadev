import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Circle, Radio, AlertTriangle } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useBeatsQuery } from "@/lib/panel-queries";
import { getNodeBeats } from "@/lib/node-feed";
import { withMasterBeat } from "@/lib/master-beat";
import { NodeInstallFeed, useInstallProgress } from "@/components/node-install-feed";
import { type NodeRow, isNodeUp, liveStatus } from "@/lib/nodes-store";
import {
  getBench,
  recordSelfBench,
  type BenchResult,
  runNodeSpeedtest,
  fmtMbps,
} from "@/lib/node-bench-store";
import { probeNode } from "@/lib/node-liveness";
import { api } from "@/lib/api";
import { CORE_SERVICES, beatIsFresh, provisionPercent, runningServices, servicesStep } from "@/lib/provision-services";

type Beat = {
  lastSeenAt: number;
  installed?: boolean;
  version?: string;
  services?: Record<string, { installed?: boolean; running?: boolean }>;
  bench?: (BenchResult & { capacity?: BenchResult["capacity"] }) | null;
};

function benchText(b: { downMbps: number; upMbps: number; capacity?: { monthlyTiB?: number } }) {
  return `↓ ${fmtMbps(b.downMbps)} · ↑ ${fmtMbps(b.upMbps)}${b.capacity?.monthlyTiB ? ` · ${b.capacity.monthlyTiB} TiB/mo serving capacity` : ""}`;
}

function versionAtLeast(v: string | undefined, min: string) {
  const a = String(v ?? "").replace(/^[^\d]*/, "").split(".").map((x) => parseInt(x, 10) || 0);
  const b = min.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  }
  return true;
}

type Phase = {
  key: string;
  label: string;
  hint: string;
  state: "done" | "active" | "wait" | "warn";
  /** Optional steps are shown but never hold back the install percentage. */
  optional?: boolean;
};



function ago(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

/**
 * Live provisioning feed for a freshly added node.
 *
 * Instead of a static checklist, this polls the panel's heartbeat log every
 * 2 s and lights each phase up the moment the node reports it, then pushes the
 * node's selected configs (Xray / SSH / ZIVPN users) and shows the exact
 * counts that were signalled — so the admin can watch the handshake happen.
 */
export function NodeProvisionProgress({ row }: { row: NodeRow }) {
  const [beat, setBeat] = useState<Beat | null>(null);
  const [tick, setTick] = useState(0);
  const [signal, setSignal] = useState<{
    state: "idle" | "sending" | "ok" | "fail";
    detail: string;
  }>({ state: "idle", detail: "" });
  const startedAt = useRef(Date.now());
  const pushed = useRef(false);
  const benched = useRef("");
  const [bench, setBench] = useState<{ state: "idle" | "running" | "ok" | "fail" | "skipped"; detail: string }>(
    { state: "idle", detail: "" },
  );



  // Provisioning needs a fast cadence, but it still reads the shared fleet
  // snapshot: while this card is mounted the whole page polls at 2s, and every
  // other beats consumer rides along on the same request.
  const { data: allBeats, dataUpdatedAt } = useBeatsQuery<Beat>(2_000);
  // The fleet snapshot can carry a trimmed beat for a node (and never carries
  // the panel's own box), which left this card on "no unit reported running"
  // and the install on "pending" while the node was healthy. Read the same
  // per-node slice the node detail page uses, merged with the master beat.
  const { data: nodeBeats } = useQuery({
    queryKey: ["panel", "provision-beat", row.id],
    queryFn: async () => (await withMasterBeat(await getNodeBeats<Beat>(row.id))) as Record<string, Beat>,
    refetchInterval: 3_000,
  });
  useEffect(() => {
    const a = ((allBeats as any) ?? {})[row.id] as Beat | undefined;
    const b = nodeBeats?.[row.id];
    const pickB = b && (!a || (b.lastSeenAt ?? 0) >= (a.lastSeenAt ?? 0) || !a.services);
    // Prefer whichever source actually carries a non-empty services map — an
    // empty `{}` from one feed must not hide the real states in the other.
    const hasSvc = (x?: Beat) => !!x?.services && Object.keys(x.services).length > 0;
    const services = pickB
      ? hasSvc(b) ? b!.services : hasSvc(a) ? a!.services : (b?.services ?? a?.services)
      : hasSvc(a) ? a!.services : hasSvc(b) ? b!.services : a?.services;
    const best = pickB ? { ...a, ...b, services } : a ? { ...a, services } : a;
    setBeat((best as Beat) ?? null);
    setTick((t) => t + 1);
  }, [allBeats, nodeBeats, dataUpdatedAt, row.id]);

  // Remember (by this browser's clock) when the node's heartbeat timestamp last
  // moved, so a clock difference between the panel server and this computer
  // can't make a live node look silent.
  const lastSeenRef = useRef(0);
  const changeAtRef = useRef(0);
  if (beat?.lastSeenAt && beat.lastSeenAt !== lastSeenRef.current) {
    if (lastSeenRef.current) changeAtRef.current = Date.now();
    lastSeenRef.current = beat.lastSeenAt;
  }
  const fresh = !!beat && beatIsFresh(beat.lastSeenAt, changeAtRef.current, Date.now());
  // A provisioning card is often opened *after* the installer has completed.
  // Do not compare the heartbeat to this component's mount time: that made a
  // healthy node installed hours earlier look permanently "waiting for this
  // install run", so neither the account sync nor the benchmark ever ran.
  // A fresh, signed heartbeat is the installation identity proof; a deleted
  // and recreated node gets a new heartbeat/fingerprint server-side.
  const currentRun = fresh;
  const svc = fresh ? (beat?.services ?? {}) : {};
  const install = useInstallProgress(row.id).data;
  const installedStack = (currentRun && !!beat?.installed) || install?.status === "success";
  const installedAtRef = useRef(0);
  if (installedStack && !installedAtRef.current) installedAtRef.current = Date.now();

  // Second opinion: when the heartbeat carries no running unit (stale beat,
  // empty services map, or the panel's own box which has no agent beat), ask
  // the node directly. Its ping answers with `systemctl is-active` per service.
  const [probe, setProbe] = useState<{
    state: "idle" | "probing" | "ok" | "fail";
    detail: string;
    services?: Record<string, boolean>;
  }>({ state: "idle", detail: "" });
  const beatRunning = runningServices(svc, null);
  const needProbe = installedStack && beatRunning.length === 0;
  useEffect(() => {
    if (!needProbe) return;
    let cancelled = false;
    const run = async () => {
      setProbe((p) => (p.state === "idle" ? { ...p, state: "probing" } : p));
      try {
        if (row.isMaster) {
          const st = await api.system.status();
          const services: Record<string, boolean> = {};
          for (const s of st?.services ?? []) {
            const name = String(s.name ?? "").toLowerCase();
            const key = CORE_SERVICES.find((k) => name === k || name.startsWith(k) || (k === "ssh" && name.includes("sshd")));
            const up = s.running ?? /^(active|running)/i.test(String(s.status ?? ""));
            if (key && up) services[key] = true;
          }
          if (!cancelled) setProbe({ state: "ok", detail: "panel server", services });
          return;
        }
        const r = await probeNode(row);
        if (cancelled) return;
        setProbe(
          r.reachable
            ? { state: "ok", detail: r.detail, services: r.services ?? {} }
            : { state: "fail", detail: r.detail },
        );
      } catch (e) {
        if (!cancelled) setProbe({ state: "fail", detail: (e as Error).message || "unreachable" });
      }
    };
    void run();
    const t = setInterval(run, 10_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [needProbe, row]);
  const running = runningServices(svc, needProbe ? probe.services : null);
  const nodeOnline =
    (fresh && !!beat?.installed) || (!!row.isMaster && isNodeUp(liveStatus(row)));
  const servicesPhase = servicesStep({
    running,
    installedStack,
    installedAt: installedAtRef.current,
    now: Date.now(),
    probe,
    reported: svc,
    nodeOnline,
  });

  // A brand-new node has no accounts assigned to it yet, so the installer must
  // NOT try to deliver any: pushing an empty set here is what produced the red
  // "push failed — RPC verification failed" and stalled the checklist. The node
  // is registered and paired at this point; the moment an admin assigns an
  // account to it, the account push happens automatically (and the background
  // reconciler retries anything that does not land immediately).
  useEffect(() => {
    if (pushed.current || !currentRun || !installedStack) return;
    pushed.current = true;
    setSignal({
      state: "ok",
      detail: "node registered — accounts sync automatically when you assign them",
    });
  }, [currentRun, installedStack, row.id]);



  // Capacity benchmark. The panel never runs it on a remote node: the NODE
  // starts its own speed test once the install is complete (several servers,
  // ~20 s each, ~2 min total) and reports the result in its heartbeat. This
  // card only displays "pending" / "running" / the numbers. The panel's own
  // box (master) is measured locally, once.
  const isLocal = row.id === "local-01" || !!row.isMaster;
  useEffect(() => {
    if (!isLocal || !fresh || !installedStack || benched.current) return;
    benched.current = "local";
    const cached = getBench(row.id).bench;
    if (cached?.ok && Date.now() - cached.measuredAt < 24 * 3_600_000) {
      setBench({ state: "ok", detail: benchText(cached) });
      return;
    }
    setBench({ state: "running", detail: "measuring the panel server's uplink…" });
    void runNodeSpeedtest(row).then((r) =>
      setBench(r.ok || r.downMbps > 0
        ? { state: "ok", detail: benchText(r) }
        : { state: "skipped", detail: `couldn't measure (${r.error || "no answer"})` }),
    );
  }, [isLocal, fresh, installedStack, row]);

  useEffect(() => {
    if (isLocal) return;
    const own = beat?.bench as (BenchResult & { state?: string }) | null | undefined;
    if (!installedStack) {
      setBench({ state: "idle", detail: "" });
      return;
    }
    if (own && own.state !== "running" && own.state !== "pending" && own.measuredAt) {
      if (own.ok) {
        recordSelfBench(row.id, own as BenchResult);
        setBench({ state: "ok", detail: benchText(own) });
      } else {
        setBench({ state: "skipped", detail: `couldn't measure (${own.error || "no server reachable"}) — the node retries by itself` });
      }
      return;
    }
    if (own?.state === "running") {
      setBench({ state: "running", detail: "node is running its own speed test (~2 min)…" });
      return;
    }
    if (beat?.version && !versionAtLeast(beat.version, "2.39.0") && !own) {
      setBench({ state: "skipped", detail: "update the node to 2.39.0 or newer — it runs the benchmark itself" });
      return;
    }
    setBench({ state: "idle", detail: "benchmark pending — the node starts it about a minute after install" });
  }, [isLocal, installedStack, beat?.bench, beat?.version, row.id]);


  const phases: Phase[] = [
    {
      key: "cmd",
      label: "Bootstrap command issued",
      hint: "run the one-liner on the node over SSH",
      state: "done",
    },
    {
      key: "handshake",
      label: "Agent handshake",
      hint: currentRun
        ? `agent ${beat?.version || "node"} checked in ${ago(Date.now() - (beat?.lastSeenAt ?? 0))} ago`
        : "waiting for the node's first heartbeat…",
      state: currentRun ? "done" : "active",
    },
    {
      key: "stack",
      label: "VPN stack installed (SSH · Xray · ZIVPN · nginx · TLS)",
      hint: installedStack
        ? "installer reported completion"
        : currentRun
          ? "installer still running on the node…"
          : "pending handshake",
      state: installedStack ? "done" : currentRun ? "active" : "wait",
    },
    {
      key: "services",
      label: "Services running",
      hint: servicesPhase.hint,
      state: servicesPhase.state,
    },
    {
      key: "signal",
      label: "Xray config sync",
      hint:
        signal.state === "ok"
          ? signal.detail
          : signal.state === "fail"
            ? `${signal.detail} — will retry automatically`
            : signal.state === "sending"
              ? "sending protocols + xray config…"
              : "starts automatically once the stack is up",
      state:
        signal.state === "ok"
          ? "done"
          : signal.state === "fail"
            ? "warn"
            : signal.state === "sending"
              ? "active"
              : "wait",
    },
    {
      key: "bench",
      label: "Capacity benchmark (optional)",
      optional: true,
      hint:
        bench.state === "ok" || bench.state === "skipped"
          ? bench.detail
          : bench.state === "fail"
            ? `${bench.detail} — optional, install is unaffected`
            : bench.state === "running"
              ? bench.detail || "node is running its own speed test…"
              : bench.detail || "benchmark pending — runs on the node after install",
      state:
        bench.state === "ok" || bench.state === "skipped" || bench.state === "fail"
          ? "done"
            : bench.state === "running"
            ? "active"
            : "wait",
    },

  ];

  const pct = provisionPercent(phases);

  return (
    <div className="space-y-3">
    <NodeInstallFeed nodeId={row.id} nodeReady={fresh && !!beat?.installed} />
    <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <Radio
            className={`h-3.5 w-3.5 ${fresh ? "animate-pulse text-success" : "text-muted-foreground"}`}
          />
          <span className="font-medium text-muted-foreground">Live provisioning</span>
        </div>
        <span className="mono text-xs tabular-nums text-muted-foreground">
          {pct === 100 ? "Ready · 100%" : `${pct}%`} · {ago(Date.now() - startedAt.current)} elapsed
          <span className="sr-only">{tick}</span>
        </span>
      </div>
      <div className="mb-3 h-1 overflow-hidden rounded-full bg-border/60">
        <div
          className="h-full rounded-full bg-primary transition-all duration-500"
          style={{ width: `${pct}%` }}
        />
      </div>
      <ul className="space-y-2">
        {phases.map((p) => (
          <li key={p.key} className="flex items-start gap-2">
            {p.state === "done" ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
            ) : p.state === "active" ? (
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary" />
            ) : p.state === "warn" ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            ) : (
              <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground/50" />
            )}
            <div className="min-w-0">
              <div className={`text-[11px] ${p.state === "wait" ? "text-muted-foreground" : ""}`}>
                {p.label}
              </div>
              <div className="mono text-[10.5px] text-muted-foreground">{p.hint}</div>
            </div>
          </li>
        ))}
      </ul>
    </div>
    </div>
  );
}
