# Copy the vendor's pinned multi-architecture CLI into the tools-only binary volume.
FROM ghcr.io/grafana/gcx:v1.9.1 AS vendor
FROM busybox:1.37.0
COPY --from=vendor /usr/local/bin/gcx /usr/local/bin/gcx
CMD ["sh", "-c", "cp /usr/local/bin/gcx /out/gcx && chmod 755 /out/gcx"]
