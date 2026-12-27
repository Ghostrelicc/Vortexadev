import { useEffect, useState } from "react";

/**
 * Last-viewed snapshot kept in localStorage so the dashboard can show
 * something useful while offline. No service worker caching is involved:
 * this only stores a small JSON summary, never app shells or assets.
 */
export function useOfflineSnapshot<T>(key: string) {
  const storageKey = `ui:snapshot:${key}:v1`;
  const [snapshot, setSnapshot] = useState<{ at: number; data: T } | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { at?: unknown; data?: T };
      if (parsed && typeof parsed.at === "number" && parsed.data !== undefined) {
        setSnapshot({ at: parsed.at, data: parsed.data });
      }
    } catch { /* corrupt snapshot */ }
  }, [storageKey]);

  const save = (data: T) => {
    const next = { at: Date.now(), data };
    setSnapshot(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* quota */ }
  };

  return { snapshot, save };
}
