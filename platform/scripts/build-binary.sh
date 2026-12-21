#!/usr/bin/env bash
set -euo pipefail

# Build the Airalogy CLI and API server. Web assets, plugins and worker files ship separately.
# Usage: bash scripts/build-binary.sh [output_path]
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_PATH="${1:-$ROOT_DIR/dist/airalogy}"

mkdir -p "$(dirname "$OUT_PATH")"

echo "[build-binary] Compiling TS workspace..."
cd "$ROOT_DIR"
pnpm build:core
pnpm build:server

echo "[build-binary] Compiling single executable to $OUT_PATH..."
bun build "$ROOT_DIR/apps/cli/src/main.ts" \
  --compile \
  --outfile "$OUT_PATH"

chmod +x "$OUT_PATH"
echo "[build-binary] Done: $OUT_PATH ($(du -h "$OUT_PATH" | awk '{print $1}'))"
