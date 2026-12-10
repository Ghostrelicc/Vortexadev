let slot = 0;
const SLOT_MS = 120;
const SLOT_WRAP = 12;

export function nextOffset(): number {
  const i = slot++ % SLOT_WRAP;
  return i * SLOT_MS + Math.random() * SLOT_MS;
}

export function waitForQueryStagger(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  return new Promise((resolve) => {
    window.setTimeout(resolve, nextOffset());
  });
}

export function staggered<T>(fn: () => Promise<T>): () => Promise<T> {
  return async () => {
    await waitForQueryStagger();
    return fn();
  };
}
