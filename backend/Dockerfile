FROM golang:1.26.12-bookworm AS builder

WORKDIR /app

# Copy go mod and sum files first for better caching
COPY go.mod go.sum ./

# Download dependencies (cached unless go.mod/go.sum change)
RUN go mod download && go mod verify

# Copy source code
COPY . .

# Build the application with version info
ARG VERSION=dev
ARG COMMIT=unknown
ARG BUILD_TIME
RUN CGO_ENABLED=0 GOOS=linux go build \
    -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.buildTime=${BUILD_TIME}" \
    -o server ./cmd/server

# Use a smaller base image for the final container
FROM debian:bookworm-slim

WORKDIR /app

# CI passes a new value per build (the commit SHA, or the run ID for scheduled
# scans), so the package step below runs again instead of reusing a layer
# from a self-hosted runner's shared build cache.
ARG CACHE_BUST
# Install PostgreSQL client and jq for JSON validation
RUN apt-get update && \
    apt-get install -y curl gnupg2 jq apt libapt-pkg6.0 && \
    curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /usr/share/keyrings/postgresql-keyring.gpg && \
    echo "deb [signed-by=/usr/share/keyrings/postgresql-keyring.gpg] http://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list && \
    apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends && \
    apt-get install -y postgresql-client-17 libbrotli1 libssl3 libpam0g libpam-modules libpam-modules-bin libpam-runtime libzstd1 zlib1g && \
    # Require the APT fixes reported by CVE-2026-109518.
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' apt)" ge 2.6.2 && \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libapt-pkg6.0)" ge 2.6.2 && \
    # Reject cached or stale repository packages affected by CVE-2026-32316.
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' jq)" ge 1.6-2.1+deb12u3 && \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libjq1)" ge 1.6-2.1+deb12u3 && \
    # Require the security fixes reported by the image vulnerability gate.
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libbrotli1)" ge 1.0.9-2+deb12u1 && \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssl3)" ge 3.0.22-1~deb12u2 && \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpam0g)" ge 1.5.2-6+deb12u3 && \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpam-modules)" ge 1.5.2-6+deb12u3 && \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge 1.5.4+dfsg2-5+deb12u1 && \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' zlib1g)" ge 1:1.2.13.dfsg-1+deb12u1 && \
    rm -rf /var/lib/apt/lists/*

# Copy the binary from builder
COPY --from=builder /app/server .
COPY --from=builder /app/migrations ./migrations

# Expose the internal port the server listens on
EXPOSE 8000

# Run the application
CMD ["./server"]
