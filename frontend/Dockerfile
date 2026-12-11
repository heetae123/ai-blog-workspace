# Build context: repository root (compose.yaml). Needs packages/converter (@aibw/converter).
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
ARG VITE_CSRF_COOKIE_NAME
RUN test -n "$VITE_CSRF_COOKIE_NAME" || (echo "ERROR: build arg VITE_CSRF_COOKIE_NAME is required (per-environment CSRF cookie name)" >&2; exit 1)
RUN VITE_CSRF_COOKIE_NAME="$VITE_CSRF_COOKIE_NAME" npm run build

FROM nginxinc/nginx-unprivileged:1.28-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/frontend/dist /usr/share/nginx/html
EXPOSE 8080
