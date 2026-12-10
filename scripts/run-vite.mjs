import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [command, ...args] = process.argv.slice(2);
if (!["dev", "build", "preview"].includes(command)) {
  console.error("Expected dev, build, or preview.");
  process.exit(2);
}

const root = fileURLToPath(new URL("../", import.meta.url));
const env = { ...process.env };
const heap = env.PANEL_BUILD_HEAP_MB || "4096";
if (!/^\d+$/.test(heap) || Number(heap) < 256) {
  console.error("PANEL_BUILD_HEAP_MB must be an integer of at least 256.");
  process.exit(2);
}
if (command === "dev") env.GRVPN_ALLOW_INSECURE_DEV = "1";

function run(args) {
  const child = spawnSync(process.execPath, args, { cwd: root, env, stdio: "inherit" });
  if (child.error) console.error(child.error.message);
  if (child.status !== 0) process.exit(child.status ?? 1);
}

if (command === "build") run(["scripts/pre-build-cleanup.mjs"]);
const nodeArgs = ["--max-old-space-size=" + heap, "node_modules/vite/bin/vite.js", command, ...args];
if (command === "dev") nodeArgs.push("--host", "127.0.0.1");
run(nodeArgs);
