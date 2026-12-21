import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, AlertCircle, Eye, EyeOff } from "lucide-react";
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
      <div aria-hidden className="pointer-events-none absolute inset-0 grid-lines opacity-70" />

      <div className="relative grid min-h-dvh place-items-center px-5 py-10">
        <section className="w-full max-w-[410px]">
          <div className="panel relative overflow-hidden px-6 py-8 sm:px-9 sm:py-10">
            <div aria-hidden className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary to-transparent" />
            <img src={brandWordmark} alt="ReignovaX VPN" className="mb-8 h-auto w-44 rounded-lg bg-black p-2" fetchPriority="high" />
            <h1 className="font-display text-2xl font-semibold tracking-tight">Sign in</h1>
            <p className="mt-1.5 text-sm text-muted-foreground">Access your operator console.</p>

            <form
              className="mt-7 space-y-5"
              onSubmit={(e) => { e.preventDefault(); if (!login.isPending) login.mutate(); }}
            >
              <div className="space-y-2">
                <Label htmlFor="u" className="text-[13px] font-medium text-foreground">Username</Label>
                <Input
                  id="u"
                  autoComplete="username"
                  value={u}
                  onChange={(e) => setU(e.target.value)}
                  required
                  placeholder="operator"
                  className="h-11 border-border/70 bg-background/50"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="p" className="text-[13px] font-medium text-foreground">Password</Label>
                <div className="relative"><Input
                  id="p"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={p}
                  onChange={(e) => setP(e.target.value)}
                  required
                  placeholder="••••••••"
                  className="h-11 border-border/70 bg-background/50 pr-12"
                /><Button type="button" variant="ghost" size="icon" className="absolute right-1 top-1 text-muted-foreground hover:text-foreground" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(value => !value)}>{showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</Button></div>
              </div>

              <Button
                type="submit"
                size="lg"
                className="h-11 w-full font-semibold"
                loading={login.isPending}
              >
                {login.isPending ? "Signing in…" : (
                  <>
                    Sign in
                    <ArrowRight className="ml-2 h-4 w-4" />
                  </>
                )}
              </Button>

              {error && (
                <div
                  role="alert"
                  className="flex items-center gap-3 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-[11px] text-destructive"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 text-destructive" />
                  <p className="font-medium">{error}</p>
                </div>
              )}
            </form>

            <p className="mt-6 text-center text-[11px] text-muted-foreground">
              Administrator access only
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
