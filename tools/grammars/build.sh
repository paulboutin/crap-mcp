#!/usr/bin/env bash
set -euo pipefail

# Build tools stay outside the runtime installation and source checkout.
recipe="$(cd "$(dirname "$0")" && pwd)"
out="${1:?Usage: build.sh OUTPUT_DIRECTORY}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
build="$(mktemp -d "${TMPDIR:-/tmp}/crap-grammars.XXXXXX")"
trap 'rm -rf "$build"' EXIT
cp "$recipe/package.json" "$recipe/package-lock.json" "$build/"
(
  cd "$build"
  npm ci --ignore-scripts
  npm rebuild tree-sitter-cli
)
source_dir="$build/node_modules/tree-sitter-typescript"
patch -d "$source_dir" -p1 < "$recipe/import-type-arrays.patch"
cli="$build/node_modules/.bin/tree-sitter"
for dialect in typescript tsx; do
  (
    cd "$source_dir/$dialect"
    "$cli" generate --abi 14
    "$cli" build --wasm -o "$out/tree-sitter-$dialect.wasm"
  )
done
shasum -a 256 "$out"/*.wasm
