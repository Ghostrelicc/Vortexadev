import { memo } from "react";
import { flagFor } from "@/lib/nodes-store";

interface CountryFlagProps {
  code?: string;
  className?: string;
  title?: string;
}

/**
 * Renders a consistent country flag using Twemoji images.
 * Falls back to native emoji if the image fails to load.
 */
export const CountryFlag = memo(function CountryFlag({ code, className = "", title }: CountryFlagProps) {
  if (!code) return null;
  
  const emoji = flagFor(code);
  if (code.toUpperCase() === "XX") return <span className={className} title={title}>{emoji}</span>;
  
  const codePoints = [...emoji].map(c => c.codePointAt(0)?.toString(16)).filter(Boolean).join("-");
  const twemojiUrl = `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${codePoints}.png`;

  return (
    <span 
      className={`relative inline-flex shrink-0 overflow-hidden bg-muted/20 items-center justify-center ${className}`}
      title={title || code}
      style={{ aspectRatio: '4/3' }}
    >
      <img 
        src={twemojiUrl}
        alt={code}
        className="h-full w-full object-cover"
        loading="lazy"
        onError={(e) => {
          const target = e.currentTarget;
          target.style.display = 'none';
          const parent = target.parentElement;
          if (parent) {
             parent.innerText = emoji;
          }
        }}
      />
    </span>
  );
});
