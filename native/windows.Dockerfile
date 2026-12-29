# Linux BuildKit builds native Windows binaries. Only the two executables leave
# the build stage. The launcher supplies a filtered tar context on stdin.
FROM rust:1.100.1-slim-bookworm@sha256:47145dcd375f5f2a29b245a79009b5a341c6001cf42e9bff5f5e5ab9f4abf16a AS build
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev gcc-mingw-w64-x86-64-win32 \
    && rm -r /var/lib/apt/lists/* \
    && rustup target add x86_64-pc-windows-gnu
ENV CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=x86_64-w64-mingw32-gcc \
    CARGO_PROFILE_RELEASE_STRIP=symbols
WORKDIR /build
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target,id=dt-windows-gnu,sharing=locked \
    touch src/lib.rs src/bin/*.rs && cargo build --locked --release --bins --target x86_64-pc-windows-gnu -j 4 \
    && mkdir /out \
    && cp target/x86_64-pc-windows-gnu/release/dt.exe target/x86_64-pc-windows-gnu/release/dt-worker.exe /out/ \
    && x86_64-w64-mingw32-objdump -p /out/*.exe | grep 'DLL Name' > /deps \
    && cat /deps && ! grep -Ei 'lib(winpthread|gcc|stdc[+][+])' /deps

FROM scratch
COPY --from=build /out/ /
