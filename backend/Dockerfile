# Panel worker (ROLE=worker): consumes the BullMQ queue and owns the cron
# scheduler. Same image contents as the frontend, different entrypoint — the
# processors are literally the same code either side of the queue.
FROM oven/bun:1 AS build
WORKDIR /app

COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    ROLE=worker \
    PANEL_QUEUE=1 \
    PANEL_SCHEDULER=1

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.output ./.output
COPY --from=build /app/backend/worker.mjs ./backend/worker.mjs
COPY --from=build /app/scripts ./scripts

CMD ["node", "backend/worker.mjs"]
