# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS builder

RUN corepack enable && corepack prepare pnpm@10.15.0 --activate

# Build both targets from the same kernel and plugin inventory.
WORKDIR /app/platform
COPY kernel/ /app/kernel/
COPY platform/ ./
RUN pnpm install --frozen-lockfile \
 && pnpm build:all

FROM nginx:1.27-alpine AS web
COPY platform/deploy/single-lab/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/platform/packages/web-shell/dist /usr/share/nginx/html
EXPOSE 80

FROM oven/bun:1.3-alpine AS runtime

# System call allowlist for Linux worker startup. No privileged container required.
RUN apk add --no-cache libseccomp

# Keep sibling paths intact for pnpm links, workers and trusted plugin discovery.
WORKDIR /app/platform
COPY --from=builder /app/platform/package.json ./package.json
COPY --from=builder /app/platform/node_modules ./node_modules
COPY --from=builder /app/platform/packages ./packages
COPY --from=builder /app/platform/apps ./apps
COPY --from=builder /app/kernel/node_modules /app/kernel/node_modules
COPY --from=builder /app/kernel/packages /app/kernel/packages
COPY --from=builder /app/kernel/plugins /app/kernel/plugins
COPY --from=builder /app/kernel/tools /app/kernel/tools

ENV AIRALOGY_HOST=0.0.0.0
ENV AIRALOGY_PORT=8000
ENV AIRALOGY_DATA_DIR=/data/airalogy
ENV AIRALOGY_WEB_DIST_DIR=/app/platform/packages/web-shell/dist

EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=5s --retries=10 \
  CMD bun -e "fetch('http://127.0.0.1:8000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["bun", "apps/server/dist/main.js"]

FROM runtime AS maintenance
RUN apk add --no-cache postgresql16-client
HEALTHCHECK NONE
ENTRYPOINT ["bun","apps/server/dist/maintenance.js"]
CMD []

FROM runtime AS server
