#!/usr/bin/env bash
# ============================================================================
# Fang Setup Script - THE dev-environment entry point.
# ============================================================================
# Sets up a fresh clone:
#   1. Reads the Bun pin from package.json (packageManager) - the pin and the
#      lockfiles are the only authority; no curl|sh, no `bun update`.
#   2. Installs dependencies with `bun install --frozen-lockfile`
#      (hash-verified through bun.lock).
#   3. Builds the optional native helper through scripts/build-rust.sh when
#      cargo is available (locked against crates/fang-utils/Cargo.lock);
#      otherwise the TypeScript fallback is used.
#   4. Points you at `bun run dev`.
#
# There is no second package manager tier here on purpose: Bun owns the
# dependencies, and the committed lockfiles own the versions.
# ============================================================================

set -euo pipefail

usage() {
    cat <<'EOF'
Fang setup - prepare a fresh checkout.

Usage: scripts/setup.sh [options]

Options:
  --install-only   Install dependencies and exit (skips the native helper)
  --skip-native    Install dependencies but skip the optional Rust helper
  -h, --help       Show this help

Requires bun on PATH (https://bun.sh). Dependencies come from bun.lock with
`bun install --frozen-lockfile`; the optional native helper needs cargo.
EOF
}

# Installers and CI install directly and never select setup options.
install_only=false
skip_native=false
for option in "$@"; do
    case "$option" in
        --install-only) install_only=true ;;
        --skip-native) skip_native=true ;;
        -h|--help) usage; exit 0 ;;
        *) printf 'Unknown setup option: %s\n\n' "$option" >&2; usage >&2; exit 2 ;;
    esac
done

# Colors
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
CYAN='\033[0;36m'
RED='\033[0;31m'
NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT"

echo ""
echo -e "${CYAN}Fang Setup${NC}"
echo ""

# ============================================================================
# Platform
# ============================================================================

case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    MINGW*|MSYS*|CYGWIN*) os=win32 ;;
    *) echo -e "${RED}✗${NC} unsupported OS $(uname -s)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64) arch=x64 ;;
    *) echo -e "${RED}✗${NC} unsupported arch $(uname -m)" >&2; exit 1 ;;
esac
target="$os-$arch"

# ============================================================================
# Bun pin - package.json is the only authority
# ============================================================================

[ -f package.json ] || { echo -e "${RED}✗${NC} package.json not found" >&2; exit 1; }
[ -f bun.lock ] || { echo -e "${RED}✗${NC} bun.lock not found" >&2; exit 1; }

# Read the pin with sed: no node, no jq, nothing beyond the shell.
pinned_bun="$(sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"bun@\([^"]*\)".*/\1/p' package.json | head -n 1)"
[ -n "$pinned_bun" ] || { echo -e "${RED}✗${NC} no bun pin in package.json" >&2; exit 1; }

if ! command -v bun >/dev/null 2>&1; then
    echo -e "${RED}✗${NC} bun not found on PATH" >&2
    echo "  Install Bun from https://bun.sh, then re-run setup." >&2
    exit 1
fi

running_bun="$(bun --version)"
# Windows executables print CRLF and command substitution only strips the LF.
running_bun="${running_bun%$'\r'}"
echo -e "${CYAN}→${NC} Platform ${target}, bun ${running_bun} (pinned ${pinned_bun})"
if [ "$running_bun" != "$pinned_bun" ]; then
    # Bun cannot replace itself while it is running this script, so the pin is
    # a warning here rather than a staged download like a Python toolchain.
    echo -e "${YELLOW}!${NC} package.json pins bun ${pinned_bun} (packageManager); running ${running_bun}. CI uses the pin."
fi

# ============================================================================
# Dependencies - frozen to bun.lock
# ============================================================================

echo -e "${CYAN}→${NC} Installing dependencies from bun.lock..."
echo -e "${CYAN}→${NC} (first run on a fresh checkout can take a minute)"
if ! bun install --frozen-lockfile; then
    echo -e "${RED}✗${NC} install failed - the lockfile is the authority." >&2
    echo "  If you just changed dependencies, run 'bun install' once to update bun.lock, then re-run setup." >&2
    exit 1
fi
echo -e "${GREEN}✓${NC} Dependencies installed (frozen lockfile)"

if [ "$install_only" = true ]; then
    exit 0
fi

# ============================================================================
# Optional native helper
# ============================================================================

if [ "$skip_native" = true ]; then
    echo -e "${CYAN}→${NC} Skipping the native helper (--skip-native)."
elif command -v cargo >/dev/null 2>&1; then
    echo -e "${CYAN}→${NC} Building the optional native helper..."
    if ! bash "$SCRIPT_DIR/build-rust.sh"; then
        echo -e "${YELLOW}!${NC} Native build failed - the TypeScript fallback will be used."
    fi
else
    echo -e "${CYAN}→${NC} cargo not found - skipping native build (the TypeScript fallback will be used)."
fi

# The FFI bridge loads target/release first, then target/debug; report what the
# CLI will actually find so a skipped or failed build is visible here.
case "$os" in
    linux) native_lib="$ROOT/crates/fang-utils/target/release/libfang_utils.so" ;;
    darwin) native_lib="$ROOT/crates/fang-utils/target/release/libfang_utils.dylib" ;;
    win32) native_lib="$ROOT/crates/fang-utils/target/release/fang_utils.dll" ;;
esac
if [ -f "$native_lib" ]; then
    echo -e "${GREEN}✓${NC} Native helper available ($native_lib)"
else
    echo -e "${CYAN}→${NC} Native helper not built - Fang will use the TypeScript fallback."
fi

# ============================================================================
# Done
# ============================================================================

echo ""
echo -e "${GREEN}✓ Setup complete!${NC}"
echo ""
echo "Next steps:"
echo ""
echo "  bun run dev        # run the CLI from source"
echo "  bun run typecheck  # type gate before a pull request"
echo "  bun run check      # offline check suite"
echo ""
