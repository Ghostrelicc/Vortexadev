import { Toaster as Sonner } from "sonner";
import { useEffect, useState } from "react";
import { CheckCircle2, XCircle, AlertTriangle, Info, Loader2 } from "lucide-react";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ ...props }: ToasterProps) => {
  // Follow the panel's class-based theme (.dark/.light on <html>) so toasts
  // match in both themes. SSR-safe: server and first client render both use
  // the "dark" default, then this syncs post-hydration and on every toggle.
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  useEffect(() => {
    const read = () =>
      setTheme(document.documentElement.classList.contains("light") ? "light" : "dark");
    read();
    const obs = new MutationObserver(read);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return (
    <Sonner
      className="toaster group"
      theme={theme}
      position="top-right"
      expand
      closeButton
      gap={10}
      offset={20}
      duration={4500}
      visibleToasts={4}
      style={{ "--width": "372px" } as React.CSSProperties}
      icons={{
        success: <CheckCircle2 className="h-4 w-4 text-emerald-400" />,
        error: <XCircle className="h-4 w-4 text-rose-400" />,
        warning: <AlertTriangle className="h-4 w-4 text-amber-400" />,
        info: <Info className="h-4 w-4 text-sky-400" />,
        loading: <Loader2 className="h-4 w-4 text-primary animate-spin" />,
      }}
      toastOptions={{
        classNames: {
          toast:
            "group toast pointer-events-auto relative isolate flex w-full items-start gap-2.5 overflow-hidden rounded-xl border p-3 pl-4 pr-8 " +
            "shadow-[0_20px_50px_-20px_rgba(0,0,0,0.9)] ring-1 ring-inset ring-white/5 backdrop-blur-xl transition-colors " +
            "group-[.toaster]:bg-card/95 group-[.toaster]:text-foreground group-[.toaster]:border-border/60 " +
            "hover:group-[.toaster]:border-border " +
            // hairline accent rail + a very soft tint wash behind the content
            "before:absolute before:inset-y-1.5 before:left-0 before:w-[2px] before:rounded-full before:content-[''] " +
            "after:pointer-events-none after:absolute after:inset-0 after:content-[''] after:-z-10",
          title: "text-[12.5px] font-semibold leading-tight tracking-[-0.01em] text-foreground",
          description:
            "group-[.toast]:text-muted-foreground text-xs mt-1 leading-[1.45] [font-variant-numeric:tabular-nums]",
          icon: "shrink-0 mt-px",
          closeButton:
            "!absolute !right-1.5 !top-1.5 !left-auto !translate-x-0 !translate-y-0 !h-5 !w-5 !rounded-md !bg-transparent !border-0 !text-muted-foreground/50 hover:!bg-muted/50 hover:!text-foreground transition-colors",
          actionButton:
            "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground group-[.toast]:rounded-md group-[.toast]:px-2.5 group-[.toast]:h-7 group-[.toast]:text-xs group-[.toast]:font-semibold",
          cancelButton:
            "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground group-[.toast]:rounded-md group-[.toast]:px-2.5 group-[.toast]:h-7 group-[.toast]:text-xs",
          success: "group-[.toaster]:before:!bg-emerald-400 group-[.toaster]:after:bg-gradient-to-r group-[.toaster]:after:from-emerald-500/[0.07] group-[.toaster]:after:to-transparent",
          error: "group-[.toaster]:before:!bg-rose-400 group-[.toaster]:after:bg-gradient-to-r group-[.toaster]:after:from-rose-500/[0.08] group-[.toaster]:after:to-transparent",
          warning: "group-[.toaster]:before:!bg-amber-400 group-[.toaster]:after:bg-gradient-to-r group-[.toaster]:after:from-amber-500/[0.07] group-[.toaster]:after:to-transparent",
          info: "group-[.toaster]:before:!bg-sky-400 group-[.toaster]:after:bg-gradient-to-r group-[.toaster]:after:from-sky-500/[0.07] group-[.toaster]:after:to-transparent",
          loading: "group-[.toaster]:before:!bg-primary group-[.toaster]:after:bg-gradient-to-r group-[.toaster]:after:from-primary/[0.07] group-[.toaster]:after:to-transparent",
          default: "group-[.toaster]:before:bg-primary/50 group-[.toaster]:after:bg-gradient-to-r group-[.toaster]:after:from-primary/[0.05] group-[.toaster]:after:to-transparent",
        },
      }}
      {...props}
    />
  );
};


export { Toaster };
