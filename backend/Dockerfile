# Build context: repository root (compose.yaml). Needs packages/converter for the A04 CLI.
FROM node:22-slim AS converter
WORKDIR /src
COPY packages/converter/package.json packages/converter/package-lock.json ./
RUN npm ci
COPY packages/converter/ ./
RUN npm run build

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    AIBW_NODE_BIN=/usr/local/bin/node AIBW_CONVERTER_CLI=/opt/converter/cli.mjs

# Node runtime for the shared TypeScript converter (AUD-02); the CLI bundle has no npm deps.
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=converter /usr/local/bin/node /usr/local/bin/node
COPY --from=converter /src/dist/cli.mjs /opt/converter/cli.mjs

RUN useradd --create-home --uid 1000 app && mkdir -p /data && chown app:app /data
WORKDIR /app

COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# The RAG service (A13, docs/planning/B01) runs from this image as well: Compose service `rag`. It has
# an environment of its own and nothing in common with the backend but the image, so that a release
# is still two images.
COPY rag/requirements-service.txt /opt/rag/
RUN python -m venv /opt/rag/venv \
    && /opt/rag/venv/bin/pip install --no-cache-dir -r /opt/rag/requirements-service.txt
COPY rag/aibw_rag/ /opt/rag/aibw_rag/
COPY rag/examples/ /opt/rag/examples/

COPY --chown=app:app backend/ .
USER app

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=4).status == 200 else 1)"

# No gunicorn access log: RequestLogMiddleware emits one JSON line per request.
CMD ["gunicorn", "config.wsgi:application", "--bind", "0.0.0.0:8000", "--workers", "2"]
