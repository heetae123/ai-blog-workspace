# Build context: repository root (compose.yaml). Needs packages/converter (@aibw/converter) and the 3D scenes of the
# RAG lab (@aibw/sim).
FROM node:22-alpine AS converter
WORKDIR /src/packages/converter
COPY packages/converter/package.json packages/converter/package-lock.json ./
RUN npm ci
COPY packages/converter/ ./
RUN npm run build

FROM node:22-alpine AS build
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
COPY --from=converter /src/packages/converter/dist /src/packages/converter/dist
COPY --from=converter /src/packages/converter/package.json /src/packages/converter/package.json
COPY rag/aibw_rag/web/sim /src/rag/aibw_rag/web/sim
COPY rag/aibw_rag/web/vendor/three /src/rag/aibw_rag/web/vendor/three
# Environment-neutral build: the CSRF token comes from GET /auth/csrf at runtime (MODULE_CONTRACTS 21).
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.28-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/frontend/dist /usr/share/nginx/html
EXPOSE 8080
