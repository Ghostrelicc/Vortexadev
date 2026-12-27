import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, AlertCircle, Eye, EyeOff, LockKeyhole, ShieldCheck, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { markSignedIn } from "@/lib/session";
import brandWordmark from "@/assets/reignovax-wordmark.webp";
import { toast } from "sonner";

export const Route = createFileRoute("/login")({
  head: () => ({ meta: [
{ title: "Sign in — ReignovaX VPN" },
{ name: "description", content: "Sign in to the ReignovaX VPN management panel." },
{ property: "og:title", content: "Sign in — ReignovaX VPN" },
{ property: "og:description", content: "Sign in to the ReignovaX VPN management panel." },
{ property: "og:type", content: "website" },
{ name: "twitter:card", content: "summary" }
] }),
  component: LoginPage,
});

function loginErrorMessage(e: Error & { status?: number }): string {
  const status = e.status ?? 0;
  if (status === 401 || status === 403) return "Incorrect username or password.";
  if (status === 429) return "Too many attempts. Wait a moment and try again.";
  if (status === 503) return "Panel is under maintenance. Try again in a minute.";
  if (status >= 500) return "The panel service is not responding. Try again shortly.";
  if (/network error/i.test(e.message)) return "Can't reach the panel. Check your connection.";
  return e.message || "Sign-in failed.";
}

function LoginPage() {
  const [u, setU] = useState("");
  const [p, setP] = useState("");
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const login = useMutation({
    mutationFn: () => api.auth.login(u, p),
    onSuccess: async () => {
      setError("");
      // Trust the just-issued session immediately; the route guard must not
      // race a fresh /auth/me and bounce back to /login when it is slow.
      markSignedIn();
      await qc.invalidateQueries({ queryKey: ["me"] });
      toast.success("Welcome back");
      const next = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("next") : "";
      if (next && /^\/(?![\/\\])/u.test(next) && !/[\u0000-\u001f]/u.test(next) && !next.startsWith("/api")) {
        window.location.assign(next);
        return;
      }
      navigate({ to: "/" });
    },
    onError: (e: Error & { status?: number }) => {
      // Inline alert is the primary feedback here; a toast as well would show
      // the same sentence twice.
      setError(loginErrorMessage(e));
    },
  });

  return (
    <div className="relative min-h-screen overflow-hidden bg-background">
      <div aria-hidden className="pointer-events-none absolute inset-0 app-canvas" />
      <div aria-hidden className="pointer-events-none absolute inset-0 grid-lines opacity-60" />
      <div aria-hidden className="pointer-events-none absolute left-1/2 top-[-20rem] h-[36rem] w-[56rem] -translate-x-1/2 rounded-full bg-primary/[0.11] blur-[120px]" />
      <div aria-hidden className="pointer-events-none absolute bottom-[-14rem] right-[-10rem] h-[28rem] w-[28rem] rounded-full bg-info/[0.05] blur-[110px]" />

      <div className="relative grid min-h-dvh place-items-center px-5 py-10">
        <section className="w-full max-w-[420px]">
          <div className="relative overflow-hidden rounded-2xl border border-border bg-card p-6 sm:p-8">
            <div className="relative flex items-center justify-between gap-3">
              <div className="inline-flex items-center rounded-lg border border-border bg-black p-1.5">
                <img src={brandWordmark} alt="ReignovaX VPN" className="h-8 w-auto" fetchPriority="high" />
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2.5 py-1 text-micro font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                <ShieldCheck className="h-3 w-3" /> Admin
              </span>
            </div>

            <div className="relative mt-7">
              <h1 className="font-display text-[1.7rem] font-semibold leading-tight tracking-[-0.03em]">Sign in</h1>
              <p className="mt-1.5 text-sm text-muted-foreground">Access your operator console.</p>
            </div>

            <form
              className="relative mt-7 space-y-4"
              onSubmit={(e) => { e.preventDefault(); if (!login.isPending) login.mutate(); }}
            >
              <div className="space-y-2">
                <Label htmlFor="u" className="text-body-sm font-medium text-foreground">Username</Label>
                <div className="relative">
                  <UserRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/70" />
                  <Input
                    id="u"
                    autoComplete="username"
                    autoFocus
                    value={u}
                    onChange={(e) => setU(e.target.value)}
                    required
                    placeholder="Enter your username"
                    className="h-11 border-border/70 bg-background/55 pl-9"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="p" className="text-body-sm font-medium text-foreground">Password</Label>
                <div className="relative">
                  <LockKeyhole className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/70" />
                  <Input
                    id="p"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={p}
                    onChange={(e) => setP(e.target.value)}
                    required
                    placeholder="Enter your password"
                    className="h-11 border-border/70 bg-background/55 pl-9 pr-11"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute right-1 top-1 h-9 w-9 text-muted-foreground hover:text-foreground"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword(value => !value)}
                  >
                    {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </Button>
                </div>
              </div>

              <Button
                type="submit"
                size="lg"
                className="mt-1 h-11 w-full font-semibold"
                loading={login.isPending}
              >
                {login.isPending ? "Signing in…" : (
                  <>
                    Sign in
                    <ArrowRight className="ml-1 h-4 w-4" />
                  </>
                )}
              </Button>

              {error && (
                <div
                  role="alert"
                  className="flex items-center gap-3 rounded-lg border border-destructive/25 bg-destructive/[0.07] p-3 text-xs text-destructive"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 text-destructive" />
                  <p className="font-medium">{error}</p>
                </div>
              )}
            </form>

            <div className="relative mt-7 flex items-center gap-2 border-t border-border/60 pt-5 text-caption text-muted-foreground">
              <LockKeyhole className="h-3.5 w-3.5 text-primary/80" />
              <span>Administrator access only</span>
              <span className="ml-auto inline-flex items-center gap-1.5">
                <span aria-hidden className="size-1.5 rounded-full bg-success/85" />
                Operator console
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
