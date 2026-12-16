#!/usr/bin/env bash
# Build the native Rust helpers used by Fang.
# Usage: scripts/build-rust.sh [--debug]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CRATE="$ROOT/crates/fang-utils"

if ! command -v cargo >/dev/null 2>&1; then
  echo "cargo not found - skipping native build (the TypeScript fallback will be used)." >&2
  exit 0
fi

PROFILE="release"
if [[ "${1:-}" == "--debug" ]]; then
  PROFILE="debug"
fi

cd "$CRATE"
if [[ "$PROFILE" == "release" ]]; then
  cargo build --locked --release
else
  cargo build --locked
fi

echo "Built fang-utils ($PROFILE) at crates/fang-utils/target/$PROFILE"
