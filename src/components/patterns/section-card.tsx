import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { CardHeaderRow } from "@/components/patterns/card-header";
import { cn } from "@/lib/utils";

/**
 * A card that already owns its header. Use this instead of
 * `<Card className="p-6 space-y-3"><h3 …>Title</h3>…`, so that every card in
 * the panel shares one header padding, one divider and one title size.
 *
 * Body padding is `p-4` (the default) or `p-3` (compact) — nothing else.
 */
export function SectionCard({
  icon,
  title,
  subtitle,
  meta,
  children,
  className,
  bodyClassName,
  compact,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
  className?: string;
  bodyClassName?: string;
  compact?: boolean;
}) {
  return (
    <section className={cn("section-frame min-w-0", className)}>
      <CardHeaderRow icon={icon} title={title} subtitle={subtitle} meta={meta} className="section-frame-head" />
      {children != null && (
        <div className={cn(compact ? "px-5 py-3" : "px-5 py-5", "space-y-4", bodyClassName)}>{children}</div>
      )}
    </section>
  );
}
