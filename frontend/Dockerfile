FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_CSRF_COOKIE_NAME
RUN test -n "$VITE_CSRF_COOKIE_NAME" || (echo "ERROR: build arg VITE_CSRF_COOKIE_NAME is required (per-environment CSRF cookie name)" >&2; exit 1)
RUN VITE_CSRF_COOKIE_NAME="$VITE_CSRF_COOKIE_NAME" npm run build

FROM nginxinc/nginx-unprivileged:1.28-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
