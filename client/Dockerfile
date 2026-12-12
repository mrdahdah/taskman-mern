# syntax=docker/dockerfile:1
# Build from the repo root: docker build -f client/Dockerfile -t taskman-web .
FROM node:22-alpine AS build
RUN corepack enable && corepack prepare pnpm@10 --activate
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY client/package.json client/
COPY services/api/package.json services/api/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "client..."
COPY client client
# Same-origin API through the ingress; the socket connects to this page's origin at /api/socket
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL
# Optional integrations, baked in at build time (empty = off): docker build --build-arg VITE_SENTRY_DSN=...
ARG VITE_SENTRY_DSN=
ARG VITE_SENTRY_TRACES_SAMPLE_RATE=
ARG VITE_POSTHOG_KEY=
ARG VITE_POSTHOG_HOST=
ENV VITE_SENTRY_DSN=$VITE_SENTRY_DSN \
    VITE_SENTRY_TRACES_SAMPLE_RATE=$VITE_SENTRY_TRACES_SAMPLE_RATE \
    VITE_POSTHOG_KEY=$VITE_POSTHOG_KEY \
    VITE_POSTHOG_HOST=$VITE_POSTHOG_HOST
RUN pnpm --filter client build

# Current stable line (the 1.27 image sat on an end-of-life Alpine release)
FROM nginxinc/nginx-unprivileged:1.29-alpine AS runtime
# Apply Alpine security updates (the base image can lag behind fixed packages), then drop back to the unprivileged user
USER root
RUN apk upgrade --no-cache
USER 101
COPY client/nginx.conf /etc/nginx/conf.d/default.conf
# Optional /api proxy, enabled by API_UPSTREAM at container start (docker compose); off by default
COPY --chmod=755 client/nginx-api-proxy.sh /docker-entrypoint.d/30-api-proxy.sh
COPY --from=build /repo/client/dist /usr/share/nginx/html
# nginx-unprivileged already runs as uid 101; stated explicitly so scanners and reviewers see it
USER 101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
