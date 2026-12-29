# The network helper runs in the isolated network image, so glibc is unsuitable.
FROM rust:1.100.1-slim-bookworm@sha256:47145dcd375f5f2a29b245a79009b5a341c6001cf42e9bff5f5e5ab9f4abf16a AS build
RUN apt-get update && apt-get install -y --no-install-recommends musl-tools \
    && rm -r /var/lib/apt/lists/* && rustup target add x86_64-unknown-linux-musl
WORKDIR /build
COPY . .
ENV CARGO_PROFILE_RELEASE_STRIP=symbols
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target,id=dt-linux-musl,sharing=locked \
    touch src/lib.rs src/bin/*.rs && cargo build --locked --release --bin dt-worker --target x86_64-unknown-linux-musl -j 3 \
    && cp target/x86_64-unknown-linux-musl/release/dt-worker /dt-worker
FROM scratch
COPY --from=build /dt-worker /
