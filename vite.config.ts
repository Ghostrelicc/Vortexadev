// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

export default defineConfig({
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    server: { entry: "server" },
  },
  // Self-hosted VPS panel — build a standalone Node.js server (systemd runs it).
  // Inside the Lovable preview sandbox this override is ignored (the sandbox
  // forces cloudflare-module); on the user's VPS `bun run build` produces
  // .output/server/index.mjs which autoscript-web.service starts.
  nitro: {
    preset: "node-server",
    // (typed as an extra nitro option; forwarded verbatim to nitro/vite)
    ...({ 
      experimental: { websocket: true },
      inlineDynamicImports: true 
    } as Record<string, unknown>),
    // Nitro's rolldown server build names dependency chunks by package
    // (`_libs/...`) with no content hash, and long names collapse to
    // `<name>+[...].mjs`. Two distinct chunks can therefore claim the same
    // filename, and rolldown's shared CJS-interop helpers (`__commonJSMin`)
    // then resolve against the wrong file — the panel boots into
    // "TypeError: __commonJSMin is not a function" and every request 500s.
    // Emitting one self-contained server bundle removes that failure mode.
  },
});
