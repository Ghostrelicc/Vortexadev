import { useEffect, useState } from "react";

/** Display-only timezone preference (charts, timestamps). Stored under `ui:`. */
export const TIMEZONES = [
  { value: "local", label: "Local time" },
  { value: "UTC", label: "UTC" },
  { value: "Asia/Tehran", label: "Tehran (UTC+3:30)" },
  { value: "Asia/Dubai", label: "Dubai (UTC+4)" },
  { value: "Europe/Moscow", label: "Moscow (UTC+3)" },
  { value: "Europe/Berlin", label: "Berlin (UTC+1/+2)" },
  { value: "Europe/London", label: "London (UTC+0/+1)" },
  { value: "America/New_York", label: "New York (UTC-5/-4)" },
  { value: "Asia/Singapore", label: "Singapore (UTC+8)" },
] as const;

export const TIMEZONE_KEY = "ui:timezone";
export const TIMEZONE_EVENT = "ui:timezone-change";

export function readTimezone(): string {
  if (typeof window === "undefined") return "local";
  try {
    const stored = localStorage.getItem(TIMEZONE_KEY);
    if (stored && (stored === "local" || TIMEZONES.some((z) => z.value === stored))) return stored;
  } catch { /* private mode */ }
  return "local";
}

export function setTimezone(value: string) {
  const next = value === "local" || TIMEZONES.some((z) => z.value === value) ? value : "local";
  try { localStorage.setItem(TIMEZONE_KEY, next); } catch { /* quota */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(TIMEZONE_EVENT));
}

function zoneOption(tz: string): string | undefined {
  return tz === "local" ? undefined : tz;
}

export function useTimezone() {
  const [tz, setTzState] = useState("local");
  useEffect(() => {
    const sync = () => setTzState(readTimezone());
    sync();
    window.addEventListener(TIMEZONE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(TIMEZONE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return {
    tz,
    setTz: (value: string) => {
      setTimezone(value);
      setTzState(value === "local" || TIMEZONES.some((z) => z.value === value) ? value : "local");
    },
    format: (value: string | number | Date, options: Intl.DateTimeFormatOptions = {}) => {
      const date = value instanceof Date ? value : new Date(value);
      if (!Number.isFinite(date.getTime())) return "";
      try {
        return date.toLocaleString(undefined, { ...options, timeZone: zoneOption(tz) });
      } catch {
        return date.toLocaleString(undefined, options);
      }
    },
    label: TIMEZONES.find((z) => z.value === tz)?.label ?? "Local time",
  };
}
