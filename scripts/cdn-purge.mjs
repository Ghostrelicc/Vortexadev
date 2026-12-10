#!/usr/bin/env node
/**
 * Purge the CDN edge copy of the panel's HTML entry point after a deploy.
 *
 * Rules (non-negotiable):
 *   - Only the non-hashed entry point(s) are purged. /assets/* is immutable
 *     and content-hashed; purging it would throw away warm cache for nothing.
 *   - Never bulk-purge the whole zone.
 *   - No CDN configured => no-op, exit 0. Deploys must not depend on this.
 *   - Purge only fires when the frontend build output actually changed
 *     (index.html hash compared against .cdn-last-build).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { detectCdn, readEnvFile, panelUrl } from "./cdn-detect.mjs";

const ROOT = process.env.INSTALL_ROOT || process.cwd();
const STAMP = path.join(ROOT, ".cdn-last-build");

function builtIndexHtml() {
  const candidates = [
    ".output/public/index.html",
    "dist/client/index.html",
    "dist/index.html",
    ".output/public/dash/index.html",
  ].map((p) => path.join(ROOT, p));
  return candidates.find((p) => existsSync(p)) || "";
}

/** Hash of the built entry HTML; empty when there is no frontend build. */
export function buildFingerprint() {
  const file = builtIndexHtml();
  if (!file) return "";
  return createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 32);
}

export function buildChanged() {
  const fp = buildFingerprint();
  if (!fp) return { changed: false, fingerprint: "", reason: "no frontend build output" };
  const previous = existsSync(STAMP) ? readFileSync(STAMP, "utf8").trim() : "";
  return { changed: fp !== previous, fingerprint: fp, previous };
}

function recordBuild(fingerprint) {
  try {
    writeFileSync(STAMP, `${fingerprint}\n`);
  } catch {
    /* non-fatal */
  }
}

export async function purgeCloudflare({ zoneId, apiToken, urls }) {
  if (!zoneId || !apiToken) {
    return { purged: false, reason: "CF_ZONE_ID / CF_API_TOKEN not set" };
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ files: urls }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.success === false) {
    const reason = body?.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`;
    return { purged: false, reason };
  }
  return { purged: true, urls, zoneId };
}

const providers = {
  cloudflare: purgeCloudflare,
  none: async () => ({ purged: false, reason: "no CDN configured" }),
  // fastly / bunny / cloudfront plug in here behind the same interface.
};

/** Non-hashed entry paths the SPA serves. Hashed assets are never purged. */
export function entryUrls(base) {
  const root = base.replace(/\/+$/, "");
  return [`${root}/`, `${root}/index.html`, `${root}/dash/`, `${root}/dash/index.html`];
}

export async function run({ force = false } = {}) {
  const env = { ...readEnvFile(), ...process.env };
  const detection = await detectCdn();
  const provider = detection.provider || "none";

  if (provider === "none" || !providers[provider]) {
    console.log(`[deploy] CDN: none detected — skipped purge`);
    return { purged: false, provider };
  }

  const build = buildChanged();
  if (!build.changed && !force) {
    console.log(`[deploy] CDN: ${provider} — frontend build unchanged, skipped purge`);
    return { purged: false, provider, reason: "build unchanged" };
  }

  const base = panelUrl(env);
  if (!base) {
    console.log(`[deploy] CDN: ${provider} — panel URL unknown, skipped purge`);
    return { purged: false, provider, reason: "no panel url" };
  }

  const result = await providers[provider]({
    zoneId: env.CF_ZONE_ID,
    apiToken: env.CF_API_TOKEN,
    urls: entryUrls(base),
  }).catch((error) => ({ purged: false, reason: String(error) }));

  if (result.purged) {
    recordBuild(build.fingerprint);
    console.log(`[deploy] CDN: ${provider} — purged index.html (zone ${env.CF_ZONE_ID})`);
  } else {
    console.log(`[deploy] CDN: ${provider} — purge skipped: ${result.reason}`);
  }
  return { ...result, provider };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await run({ force: process.argv.includes("--force") });
  // Never fail a deploy because of a CDN step.
  process.exit(0);
}
