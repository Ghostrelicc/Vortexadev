import { Github } from "lucide-react";
import { OFFICIAL_REPO_URL, OFFICIAL_TELEGRAM_URL } from "@/lib/brand";

function TelegramIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M21.94 4.3 19.2 19.02c-.2 1.06-.86 1.32-1.74.82l-4.8-3.54-2.32 2.24c-.26.26-.47.47-.96.47l.34-4.9 8.9-8.05c.39-.34-.08-.53-.6-.19L6.02 12.8l-4.73-1.48c-1.03-.32-1.05-1.03.21-1.53l18.5-7.14c.86-.31 1.6.2 1.32 1.65Z" />
    </svg>
  );
}

/** Hardcoded official links: repository + Telegram channel. */
export function BrandLinks() {
  return (
    <div className="flex items-center gap-1">
      <a
        href={OFFICIAL_REPO_URL}
        target="_blank"
        rel="noreferrer"
        title="Official GitHub repository"
        aria-label="Open the official GitHub repository"
        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border/60 bg-card/60 text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-foreground"
      >
        <Github className="h-4 w-4" />
      </a>
      <a
        href={OFFICIAL_TELEGRAM_URL}
        target="_blank"
        rel="noreferrer"
        title="Join the Telegram channel"
        aria-label="Open the official Telegram channel"
        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border/60 bg-card/60 text-muted-foreground transition-colors hover:border-primary/60 hover:bg-primary/10 hover:text-primary"
      >
        <TelegramIcon className="h-4 w-4" />
      </a>
    </div>
  );
}

export { TelegramIcon };
