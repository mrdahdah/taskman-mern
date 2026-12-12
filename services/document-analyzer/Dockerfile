# syntax=docker/dockerfile:1
# Minimal, hardened Python base (Wolfi): far fewer OS packages than Debian slim, so the image carries no known
# HIGH/CRITICAL vulnerabilities without a fix. The builder uses the matching -dev image (it has a shell and the
# build tools); the runtime image has only Python, no shell or package manager, and runs as a non-root user.
FROM ghcr.io/astral-sh/uv:0.10.3 AS uv

FROM cgr.dev/chainguard/python:latest-dev AS builder
COPY --from=uv /uv /uvx /usr/bin/
WORKDIR /app
USER root
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_PYTHON=/usr/bin/python3
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app ./app
RUN chown -R 65532:65532 /app

FROM cgr.dev/chainguard/python:latest AS runtime
WORKDIR /app
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1
COPY --from=builder /app/.venv /app/.venv
COPY --from=builder /app/app /app/app
# Chainguard's non-root user (uid 65532)
USER nonroot
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=4).status == 200 else 1)"]
# No shell in the runtime image: Python reads PORT (set by Render and other hosts), 8000 by default
ENTRYPOINT ["python", "-c", "import os, uvicorn; uvicorn.run('app.main:app', host='0.0.0.0', port=int(os.environ.get('PORT', '8000')))"]
