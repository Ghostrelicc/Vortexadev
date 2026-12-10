import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const src = join(root, "src");
const retained = process.env.WEB_ASSET_RETENTION_DIR ||
  (process.platform === "win32" ? "" : "/var/lib/autoscript/web-assets");

function findCollisions(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  const children = entries.filter((item) => item.isDirectory());
  const names = new Set(entries.filter((item) => item.isFile()).map((item) => item.name));
  const collisions = [];
  for (const name of names) {
    const extension = extname(name);
    if (extension !== ".ts" && extension !== ".tsx") continue;
    const stem = basename(name, extension);
    for (const js of [stem + ".js", stem + ".jsx"]) {
      if (names.has(js)) collisions.push(relative(root, join(dir, js)));
    }
  }
  return collisions.concat(children.flatMap((item) => findCollisions(join(dir, item.name))));
}

const collisions = findCollisions(src);
if (collisions.length) {
  console.error("Resolve these duplicate JavaScript/TypeScript source paths before building:");
  for (const collision of collisions) console.error("  " + collision);
  process.exit(1);
}

const artifacts = [".output", "dist"].map((name) => resolve(root, name));
for (const target of artifacts) {
  if (existsSync(target) && (lstatSync(target).isSymbolicLink() || realpathSync(target) !== target)) {
    throw new Error("Refusing to clean redirected build output: " + target);
  }
}

// Retain existing hashed chunks before replacing the current release output.
if (retained) {
  for (const name of [".output/public/assets", "dist/client/assets", "dist/assets"]) {
    const assets = join(root, name);
    if (!existsSync(assets)) continue;
    try {
      mkdirSync(retained, { recursive: true });
      cpSync(assets, retained, { recursive: true, force: false, errorOnExist: false });
    } catch (error) {
      console.warn("Could not retain previous build assets:", error.message);
    }
  }
}
for (const target of artifacts) {
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
}
console.log("Pre-build cleanup complete.");
