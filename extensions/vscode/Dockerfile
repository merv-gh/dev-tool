FROM node:22-bookworm AS extract
COPY out/ide.tgz /tmp/ide.tgz
RUN echo "91df6a8166151ff511b353a9e6b55eb07ac510c72f22d1ec2b6283e97a3bdd1a  /tmp/ide.tgz" | sha256sum -c - && mkdir /opt/code-server && tar xzf /tmp/ide.tgz --strip-components=1 -C /opt/code-server
FROM node:22-bookworm
COPY --from=extract /opt/code-server /opt/code-server
COPY out/extension/ /opt/code-server/lib/vscode/extensions/dev-tool-workspaces/
WORKDIR /home/coder
CMD ["/opt/code-server/bin/code-server", "--bind-addr", "0.0.0.0:8080", "--auth", "password", "--disable-telemetry", "--disable-update-check"]
