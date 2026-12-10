import { useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

export function RouteProgress() {
  const isLoading = useRouterState({ select: (s) => s.isLoading || s.status === "pending" });
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (!isLoading) { setShow(false); return; }
    const t = setTimeout(() => setShow(true), 50);
    return () => clearTimeout(t);
  }, [isLoading]);

  return (
    <div
      aria-hidden
      className={cn(
        "pointer-events-none fixed inset-x-0 top-0 z-[60] h-[2px] overflow-hidden transition-opacity duration-300",
        show ? "opacity-100" : "opacity-0",
      )}
    >
      <div className="relative h-full w-full bg-background/20 backdrop-blur-sm">
        <div className="absolute inset-y-0 -left-1/3 w-1/3 bg-primary rounded-full animate-[route-progress_1.2s_cubic-bezier(.4,0,.2,1)_infinite] shadow-[0_0_15px_var(--color-primary)]" />
      </div>
      <style>{`
        @keyframes route-progress {
          0%   { transform: translateX(0%); }
          50%  { transform: translateX(200%); }
          100% { transform: translateX(400%); }
        }
      `}</style>
    </div>
  );
}
