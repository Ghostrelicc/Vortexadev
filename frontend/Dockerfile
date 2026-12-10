# Panel web (frontend + SSR + API routes).
#
# Multi-stage: dependencies and the Vite build never reach the runtime image.
FROM oven/bun:1 AS build
WORKDIR /app

COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

# Runtime deps only — `pg`, `ioredis`, `bullmq` are required in production
# (PROMPT.md §7); the app refuses to serve v2 endpoints without Postgres.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.output ./.output
COPY --from=build /app/backend/web-server.mjs ./backend/web-server.mjs
COPY --from=build /app/scripts ./scripts

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "backend/web-server.mjs"]
