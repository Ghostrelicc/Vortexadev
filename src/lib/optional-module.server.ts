// Runtime-only module loader.
//
// Postgres (`pg`), Redis (`ioredis`), the queue (`bullmq`) and the scheduler
// (`node-cron`) are OPTIONAL. They are installed by backend/install.sh on a
// real VPS; they are absent in the Lovable preview build and on any install
// that has not opted in yet.
//
// They are therefore never imported statically — a static import would make
// the bundler try to resolve (and bundle) them at build time. Same pattern
// the store already uses for better-sqlite3: try to require, fall back
// gracefully if it is not there.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from "node:module";

const cache = new Map<string, any>();

function requirers(): Array<(id: string) => any> {
  const out: Array<(id: string) => any> = [];
  if (typeof require !== "undefined") out.push(require as unknown as (id: string) => any);
  try {
    out.push(createRequire(import.meta.url));
  } catch {
    /* no import.meta in this build */
  }
  // Installed deps live in the install root (/opt/autoscript/node_modules),
  // which is the process cwd under systemd but not necessarily the bundle's
  // own directory.
  for (const base of [process.env.INSTALL_ROOT, process.cwd()]) {
    if (!base) continue;
    try {
      out.push(createRequire(`${base}/package.json`));
    } catch {
      /* unreadable base */
    }
  }
  return out;
}

/** Require an optional dependency. Returns null when it is not installed. */
export function optionalModule<T = any>(id: string): T | null {
  if (cache.has(id)) return cache.get(id) as T | null;
  let mod: any = null;
  for (const req of requirers()) {
    try {
      mod = req(id);
      if (mod) break;
    } catch {
      /* try the next resolution base */
    }
  }
  cache.set(id, mod);
  return mod as T | null;
}

/** Load a plain .mjs file that ships with the repo (not an npm package). */
export async function loadRepoModule<T = any>(relPath: string): Promise<T | null> {
  const fs = optionalModule<typeof import("node:fs")>("node:fs");
  const url = optionalModule<typeof import("node:url")>("node:url");
  if (!fs || !url) return null;
  const bases = [process.env.INSTALL_ROOT, process.cwd(), "/opt/autoscript"].filter(Boolean) as string[];
  for (const base of bases) {
    const p = `${base}/${relPath}`;
    try {
      if (!fs.existsSync(p)) continue;
      return (await import(/* @vite-ignore */ url.pathToFileURL(p).href)) as T;
    } catch {
      /* unreadable / not a module — try the next base */
    }
  }
  return null;
}