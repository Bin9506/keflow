# keflow (Rust backend). Two-stage build: compile in a Rust image, run on debian slim.
# Mainland NAS: bases come from the daocloud mirror (compose sets them); elsewhere override with docker.io images.
ARG BUILD_IMAGE=docker.m.daocloud.io/library/rust:1-bookworm
ARG BASE_IMAGE=docker.m.daocloud.io/library/debian:bookworm-slim

FROM ${BUILD_IMAGE} AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src ./src
# -j 2: the release build peaks around 1.5 GB RAM; keep it low on a small NAS
RUN cargo build --release --locked -j 2

FROM ${BASE_IMAGE}
ENV TZ=Asia/Shanghai APP_DIR=/app DATA_DIR=/data BACKUP_DIR=/backups PORT=8787
WORKDIR /app
COPY --from=build /src/target/release/keflow /app/keflow
# unchanged frontend + SQL the server reads at start (schema, seed, migrations)
COPY public ./public
COPY schema.sql seed.sql ./
COPY migrations ./migrations
RUN mkdir -p /data /backups
EXPOSE 8787
CMD ["/app/keflow"]
