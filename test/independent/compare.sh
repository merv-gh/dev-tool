#!/usr/bin/env bash
# Extract only tracked source and bundles. Do not start either checkout with a real home.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="$HOME/.cargo/bin:$PATH"
base=$(git rev-parse --verify "${BASE_REF:-525b33159be64ffb4d679547cf39a9daf04f34b1}^{commit}")
candidate=$(git rev-parse --verify "${NATIVE_REF:-4a5ab33736292bc2ddb61caa61270e3d3583848e}^{commit}")
tmp=$(mktemp -d "${TMPDIR:-/tmp}/dt-comparison.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/base" "$tmp/candidate"
inputs=(dist cli.js server.js lib)
git archive "$base" "${inputs[@]}" | tar -xf - -C "$tmp/base"
git archive "$candidate" "${inputs[@]}" native/{Cargo.toml,Cargo.lock,src,config.example.json,webui.env.example,worker.env.example} | tar -xf - -C "$tmp/candidate"
echo "$base" >"$tmp/base/revision"
echo "$candidate" >"$tmp/candidate/revision"
export CARGO_TARGET_DIR="$tmp/target"
args=(--locked --manifest-path "$tmp/candidate/native/Cargo.toml")
if [[ ${MEASURE:-1} == 1 ]]; then
  export MEASURE=1 RUSTFLAGS='-C instrument-coverage' LLVM_PROFILE_FILE="$tmp/build-%p-%m.profraw"
  flags=()
  if [[ $(uname) == Darwin ]]; then
    # SIGKILL on worker shutdown requires continuous profiles with page-aligned counters.
    alignment=$(printf '%x' "$(getconf PAGESIZE)")
    flags+=(-C "link-arg=-Wl,-sectalign,__DATA,__llvm_prf_cnts,$alignment,-sectalign,__DATA,__llvm_prf_data,$alignment,-sectalign,__DATA,__llvm_prf_bits,$alignment")
  fi
  for bin in dt dt-worker; do
    cargo rustc --quiet "${args[@]}" --bin "$bin" -- "${flags[@]}"
  done
else
  unset MEASURE
  cargo build --quiet "${args[@]}" --bins
fi
node test/independent/run.cjs "$tmp/base" "$tmp/candidate" "$CARGO_TARGET_DIR/debug"
