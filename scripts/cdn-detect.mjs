#!/usr/bin/env node
/**
 * CDN detection for the deploy path.
 *
 * Order of precedence:
 *   1. CDN_PROVIDER set in the environment / .env  -> always wins, no probing.
 *   2. Cached result in .env (CDN_PROVIDER + CDN_DETECTED_HOST) -> reused
 *      unless the panel host changed since the probe.
 *   3. Live HEAD probe of the panel's public URL, matching response headers.
 *
 * Prints the provider on stdout and exits 0 even when nothing is detected —
 * a missing CDN is a normal, non-fatal state.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

const ENV_FILE = process.env.PANEL_ENV_FILE || path.resolve(process.cwd(), ".env");

export function readEnvFile(file = ENV_FILE) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

function writeEnvValues(values, file = ENV_FILE) {
  let text = existsSync(file) ? readFileSync(file, "utf8") : "";
  for (const [key, value] of Object.entries(values)) {
    const re = new RegExp(`^${key}=.*$`, "m");
    if (re.test(text)) text = text.replace(re, `${key}=${value}`);
    else text += `${text.endsWith("\n") || text === "" ? "" : "\n"}${key}=${value}\n`;
  }
  try {
    writeFileSync(file, text);
  } catch {
    /* read-only checkout: detection still works, just isn't cached */
  }
}

export function providerFromHeaders(headers) {
  const get = (k) => String(headers.get(k) || "").toLowerCase();
  if (get("cf-ray") || get("server").includes("cloudflare")) return "cloudflare";
  const servedBy = get("x-served-by");
  if (servedBy.includes("cache-") || get("x-fastly-request-id")) return "fastly";
  if (get("server").includes("bunnycdn") || get("cdn-cache")) return "bunny";
  if (get("x-amz-cf-id") || get("via").includes("cloudfront")) return "cloudfront";
  return "none";
}

export function panelUrl(env = { ...readEnvFile(), ...process.env }) {
  const explicit = env.PANEL_PUBLIC_URL || env.PANEL_URL;
  if (explicit) return explicit.replace(/\/+$/, "");
  const domain = env.PANEL_DOMAIN || env.VPN_ROOT_DOMAIN;
  return domain ? `https://${domain}` : "";
}

export async function detectCdn({ probe = true } = {}) {
  const env = { ...readEnvFile(), ...process.env };
  const url = panelUrl(env);
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return "";
    }
  })();

  if (process.env.CDN_PROVIDER || env.CDN_PROVIDER_EXPLICIT === "1") {
    const provider = (process.env.CDN_PROVIDER || env.CDN_PROVIDER || "none").toLowerCase();
    return { provider, source: "env", host, url };
  }

  // Cached probe result, still valid while the host is unchanged.
  if (env.CDN_PROVIDER && env.CDN_DETECTED_HOST && env.CDN_DETECTED_HOST === host) {
    return { provider: env.CDN_PROVIDER.toLowerCase(), source: "cache", host, url };
  }

  if (!probe || !url) return { provider: "none", source: "unknown", host, url };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, { method: "HEAD", redirect: "manual", signal: controller.signal });
    clearTimeout(timer);
    const provider = providerFromHeaders(res.headers);
    writeEnvValues({ CDN_PROVIDER: provider, CDN_DETECTED_HOST: host });
    return { provider, source: "probe", host, url };
  } catch (error) {
    return { provider: "none", source: "probe-failed", host, url, error: String(error) };
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await detectCdn();
  console.log(`[deploy] CDN detect: ${result.provider} (${result.source})`);
  process.stdout.write("");
}
