// Windows-safe dev launcher for the in-app Browser preview.
// The package.json "dev" script uses POSIX-only inline env vars
// (GRVPN_ALLOW_INSECURE_DEV=1 NODE_OPTIONS=... vite dev), which fail under
// cmd.exe. This wrapper sets them in-process, then spawns vite dev; the child
// inherits NODE_OPTIONS. GRVPN_ALLOW_INSECURE_DEV=1 enables the documented
// unauthenticated local preview so authed pages are reachable without a login.
process.env.GRVPN_ALLOW_INSECURE_DEV = "1";
process.env.NODE_OPTIONS = "--max-old-space-size=4096";

import { spawn } from "node:child_process";

const child = spawn("npx", ["vite", "dev", "--port", "8080", "--strictPort"], {
  stdio: "inherit",
  shell: true,
});
child.on("exit", (code) => process.exit(code ?? 0));
