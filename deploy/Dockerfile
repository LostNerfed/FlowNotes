FROM rust:1.96-bookworm AS build
WORKDIR /work
COPY crates/sync-protocol/ crates/sync-protocol/
COPY server/ server/
RUN cargo build --release --locked --manifest-path server/Cargo.toml

FROM debian:bookworm-slim
LABEL org.opencontainers.image.title="FlowNotes Sync"
LABEL org.opencontainers.image.description="FlowNotes Sync — servidor cifrado de extremo a extremo"
LABEL org.opencontainers.image.source="https://github.com/LostNerfed/FlowNotes"
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 flownotes \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin flownotes \
    && mkdir -p /data && chown 10001:10001 /data && chmod 0700 /data
COPY --from=build /work/server/target/release/flownotes-sync /usr/local/bin/flownotes-sync
# Only the service's sources and dependencies enter the build stage.
USER 10001:10001
WORKDIR /data
ENV FLOWNOTES_DATA_DIR=/data FLOWNOTES_LISTEN=0.0.0.0:8080
EXPOSE 8080
CMD ["flownotes-sync", "serve"]
