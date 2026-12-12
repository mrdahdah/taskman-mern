# syntax=docker/dockerfile:1
# Build from the repo root: docker build -f services/api/Dockerfile -t taskman-api .
FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@10 --activate
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY services/api/package.json services/api/
COPY client/package.json client/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "server..."
COPY services/api services/api
RUN pnpm --filter server build
# Production-only dependencies plus the compiled output, copied to /out
RUN pnpm --filter server deploy --legacy --prod /out \
    && cp -r services/api/dist /out/dist

FROM node:22-alpine AS runtime
ENV NODE_ENV=production PORT=5000
# The app runs with node only: drop the bundled npm/corepack (and their transitive CVEs, e.g. cross-spawn) and
# apply Alpine security updates
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /app
COPY --from=build --chown=node:node /out/ ./
USER node
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5000/api/health >/dev/null || exit 1
CMD ["node", "dist/server.js"]
