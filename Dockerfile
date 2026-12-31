# Keep these official-image digests updated with reviewed base-image releases.
FROM rust:1-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d AS builder

WORKDIR /build

RUN apt-get update \
    && apt-get install --no-install-recommends -y pkg-config libdbus-1-dev \
    && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml Cargo.lock ./

# Compile dependencies in a layer keyed only by the manifests. Application
# source changes then reuse the expensive release dependency build.
RUN mkdir -p src \
    && printf 'pub fn dependency_warmup() {}\n' > src/lib.rs \
    && printf 'fn main() {}\n' > src/main.rs
RUN cargo build --locked --release --bin somaris

COPY openapi.json ./openapi.json
COPY examples/demo-household-v1.json ./examples/demo-household-v1.json
RUN rm -rf src
COPY src ./src
COPY ui ./ui

RUN touch src/lib.rs src/main.rs \
    && cargo build --locked --release --bin somaris

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS runtime

RUN apt-get update \
    && apt-get upgrade --no-install-recommends --yes \
    && apt-get install --no-install-recommends -y ca-certificates libdbus-1-3 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --create-home somaris \
    && mkdir /data \
    && chown somaris:somaris /data

COPY --from=builder --chown=somaris:somaris /build/target/release/somaris /usr/local/bin/somaris

WORKDIR /app
USER somaris

ENV SOMARIS_LISTEN=0.0.0.0:8080 \
    SOMARIS_DATA_DIR=/data

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["somaris", "healthcheck"]

EXPOSE 8080
VOLUME ["/data"]

ENTRYPOINT ["/usr/local/bin/somaris"]
