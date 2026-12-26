import { useEffect, useState } from "react";

export type Theme = "dark" | "light";
export type Density = "comfortable" | "compact";

export type UiPrefs = { theme: Theme; density: Density };

export const THEME_KEY = "ui:theme";
export const DENSITY_KEY = "ui:density";
export const UI_PREFS_EVENT = "ui:prefs-change";

const DEFAULT_PREFS: UiPrefs = { theme: "dark", density: "comfortable" };

function readTheme(): Theme {
  if (typeof window === "undefined") return "dark";
  try {
    return localStorage.getItem(THEME_KEY) === "light" ||
      document.documentElement.classList.contains("light")
      ? "light"
      : "dark";
  } catch {
    return "dark";
  }
}

function readDensity(): Density {
  if (typeof window === "undefined") return "comfortable";
  try {
    return localStorage.getItem(DENSITY_KEY) === "compact" ||
      document.documentElement.classList.contains("density-compact")
      ? "compact"
      : "comfortable";
  } catch {
    return "comfortable";
  }
}

export function readUiPrefs(): UiPrefs {
  return { theme: readTheme(), density: readDensity() };
}

/** Apply the preference classes to <html>; safe to call during client events. */
export function applyUiPrefs(prefs: UiPrefs = readUiPrefs()) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.toggle("light", prefs.theme === "light");
  root.classList.toggle("dark", prefs.theme === "dark");
  root.classList.toggle("density-compact", prefs.density === "compact");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", prefs.theme === "light" ? "#f5f6f8" : "#0a0b0d");
}

function announce() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(UI_PREFS_EVENT));
}

export function setTheme(theme: Theme) {
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* private mode */ }
  applyUiPrefs({ ...readUiPrefs(), theme });
  announce();
}

export function setDensity(density: Density) {
  try { localStorage.setItem(DENSITY_KEY, density); } catch { /* private mode */ }
  applyUiPrefs({ ...readUiPrefs(), density });
  announce();
}

export function toggleTheme() {
  setTheme(readTheme() === "dark" ? "light" : "dark");
}

export function toggleDensity() {
  setDensity(readDensity() === "compact" ? "comfortable" : "compact");
}

/** Live UI preferences. Starts at the server-safe default, then syncs on mount. */
export function useUiPrefs(): UiPrefs {
  const [prefs, setPrefs] = useState<UiPrefs>(DEFAULT_PREFS);
  useEffect(() => {
    const sync = () => setPrefs(readUiPrefs());
    sync();
    window.addEventListener(UI_PREFS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(UI_PREFS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return prefs;
}
