#!/bin/sh
# From the repository root. Supply only tracked build inputs to BuildKit.
set -eu
umask 077
test "$(uname -m)" = x86_64 || { echo "Worker source build requires x86_64 Linux" >&2; exit 1; }
mkdir -p .dt-worker/bin
temp=$(mktemp -d .dt-worker/.build.XXXXXX)
trap 'rm -r "$temp"' EXIT
(cd native
 git ls-files -z -- linux-worker.Dockerfile Cargo.lock Cargo.toml config.example.json worker.env.example webui.env.example \
   src/reporter.cjs src/worker-cache.gradle 'src/*.rs' > "../$temp/files"
 tar --null -T "../$temp/files" -cf "../$temp/context.tar")
docker buildx build --platform linux/amd64 --file linux-worker.Dockerfile --output "type=local,dest=$temp/out" - < "$temp/context.tar"
test -x "$temp/out/dt-worker"
mv "$temp/out/dt-worker" .dt-worker/bin/dt-worker
