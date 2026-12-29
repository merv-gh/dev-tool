# The only analysis dependency is Joern; dt's worker and scripts are shipped in dist/.
FROM node:22-bookworm AS node-runtime
FROM eclipse-temurin:21-jdk-jammy@sha256:d8f38a1b0dd10ea48bfdd161614157d29ef6154ca86371446dcd54cadcda8faf AS java-runtime
FROM ghcr.io/joernio/joern@sha256:54c7f728f813c1cefd4303e7c69c5d35003f0fc9fde1459872230e5bc4e4b7b4
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=java-runtime /opt/java/openjdk /opt/java/openjdk
ENV JAVA_HOME=/opt/java/openjdk PATH="/opt/java/openjdk/bin:${PATH}"
COPY dev/JoernSession.scala /opt/dt/JoernSession.scala
# Keep compilation cached when only the application bundle changes.
COPY dev/compile-joern.js /opt/dt/compile-joern.js
COPY dist/vendor/file-projections/joern/ /opt/dt/scripts/
ENV DT_SEMANTIC_CLASSES=/opt/dt/classes
RUN node /opt/dt/compile-joern.js /opt/joern/joern-cli /opt/dt/scripts /opt/dt/classes
COPY --chmod=755 dist/ /app/
ENV DT_HOME=/tmp/dt-semantic DT_SEMANTIC_DATA=/data/semantic DT_SEMANTIC_JOERN_VERSION=4.0.564
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8 LC_CTYPE=C.UTF-8 JAVA_TOOL_OPTIONS=-Dfile.encoding=UTF-8
WORKDIR /data
ENTRYPOINT ["node", "/app/dt.js", "semantic-worker"]
CMD ["--port", "4110"]
