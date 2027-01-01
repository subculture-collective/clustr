# Use a lightweight base image
# Build stage
FROM node:24-alpine AS build
WORKDIR /app
# Vite substitutes VITE_* values while compiling. Runtime environment passed
# to Nginx cannot change a shipped JavaScript bundle, so keep same-origin /api
# as the safe default and make a cross-origin target an explicit image input.
ARG VITE_API_URL=/api
ENV VITE_API_URL=${VITE_API_URL}
ARG VITE_CATALOG_ENABLED=false
ENV VITE_CATALOG_ENABLED=${VITE_CATALOG_ENABLED}
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi
COPY . .
RUN npm run build

# Serve stage
FROM nginx:1.31.11-alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8
# CI passes a new value per build (the commit SHA, or the run ID for scheduled
# scans), so the package step below runs again instead of reusing a layer
# from a self-hosted runner's shared build cache.
ARG CACHE_BUST
# Require fixes even when a prior upgrade layer exists in the build cache.
RUN apk upgrade --no-cache && \
    apk add --no-cache 'libexpat>=2.9.0-r0' 'libx11>=1.8.14-r0'
COPY --from=build /app/dist/ /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/nginx.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:80/ || exit 1
