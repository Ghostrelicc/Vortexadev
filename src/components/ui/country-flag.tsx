import { memo, useState } from "react";
import { Globe2, Server } from "lucide-react";
import { cn } from "@/lib/utils";

const files = import.meta.glob<string>("/node_modules/flag-icons/flags/4x3/*.svg", {
  eager: true, import: "default", query: "?url&no-inline",
});
const flags = new Map(Object.entries(files).map(([name, url]) => [name.split("/").pop()?.slice(0, -4), url]));

interface CountryFlagProps {
  code?: string;
  className?: string;
  title?: string;
}

export const CountryFlag = memo(function CountryFlag({ code, className, title }: CountryFlagProps) {
  const key = code?.trim().toLowerCase();
  const [failed, setFailed] = useState<string>();
  const url = key && key !== "xx" && key !== failed && flags.get(key);
  const label = title || (key === "xx" ? "Local node" : key?.toUpperCase() || "Unknown region");
  const Icon = key === "xx" ? Server : Globe2;
  if (!url) return <span className={cn("country-art text-muted-foreground", className)} title={label} aria-label={label} role="img"><Icon className="size-full" /></span>;
  return <img className={cn("country-art", className)} src={url} alt={label} title={label}
    loading="lazy" decoding="async" onError={() => setFailed(key)} />;
});
