#!/usr/bin/env bash
# ============================================================================
# Fang installer.
#
# Installs a released Fang CLI archive, or a local binary:
#
#   ./scripts/install.sh                          # latest GitHub release
#   ./scripts/install.sh --version 0.0.49         # a specific release
#   ./scripts/install.sh --binary ./fang          # from a local binary
#   ./scripts/install.sh --install-dir ~/bin      # elsewhere
#
# Release archives are fang-<target>.tar.gz on Linux and fang-<target>.zip
# on macOS/Windows, published with SHA256SUMS on GitHub releases. Targets
# mirror the release pipeline: <os>-<arch>[-baseline][-musl].
#
# The default install directory is ~/.fang/bin (FANG_INSTALL_DIR overrides).
# ============================================================================

set -euo pipefail

APP=fang
REPO="${FANG_RELEASE_REPO:-BlusceLabs/Fang}"
GITHUB="https://github.com"
INSTALL_DIR="${FANG_INSTALL_DIR:-$HOME/.fang/bin}"

# Real escape characters: messages carry Windows paths, and any printf %b or
# echo -e would eat their backslashes as escapes.
MUTED=$'\033[0;2m'
RED=$'\033[0;31m'
ORANGE=$'\033[38;5;214m'
NC=$'\033[0m'

usage() {
    cat <<EOF
Fang Installer

Usage: install.sh [options]

Options:
    -h, --help                Display this help message
    -v, --version <version>   Install a specific version (e.g., 0.0.49)
    -b, --binary <path>       Install from a local binary instead of downloading
        --install-dir <dir>   Install here instead of $INSTALL_DIR
        --no-modify-path      Don't modify shell config files (.zshrc, .bashrc, etc.)
        --print-target        Print the detected release target and exit

Examples:
    ./scripts/install.sh
    ./scripts/install.sh --version 0.0.49
    ./scripts/install.sh --binary ./fang
EOF
}

print_message() {
    local level=$1
    local message=$2
    local color=""
    case $level in
        error) color="${RED}" ;;
    esac
    # printf with a literal format: messages carry paths, and %b or echo -e
    # would eat their backslashes as escape sequences.
    printf '%s\n' "${color}${message}${NC}"
}

requested_version=${VERSION:-}
no_modify_path=false
binary_path=""
print_target=false

while [[ $# -gt 0 ]]; do
    case "$1" in
        -h|--help) usage; exit 0 ;;
        -v|--version)
            if [[ -n "${2:-}" ]]; then requested_version="$2"; shift 2
            else print_message error "Error: --version requires a version argument"; exit 1; fi ;;
        -b|--binary)
            if [[ -n "${2:-}" ]]; then binary_path="$2"; shift 2
            else print_message error "Error: --binary requires a path argument"; exit 1; fi ;;
        --install-dir)
            if [[ -n "${2:-}" ]]; then INSTALL_DIR="$2"; shift 2
            else print_message error "Error: --install-dir requires a path argument"; exit 1; fi ;;
        --no-modify-path) no_modify_path=true; shift ;;
        --print-target) print_target=true; shift ;;
        *) echo -e "${ORANGE}Warning: Unknown option '$1'${NC}" >&2; shift ;;
    esac
done

# ============================================================================
# Platform detection
# ============================================================================

raw_os=$(uname -s)
os=$(echo "$raw_os" | tr '[:upper:]' '[:lower:]')
case "$raw_os" in
    Darwin*) os="darwin" ;;
    Linux*) os="linux" ;;
    MINGW*|MSYS*|CYGWIN*) os="windows" ;;
    *) print_message error "Unsupported OS: $raw_os"; exit 1 ;;
esac

arch=$(uname -m)
case "$arch" in
    aarch64|arm64) arch="arm64" ;;
    x86_64|amd64) arch="x64" ;;
    *) print_message error "Unsupported architecture: $arch"; exit 1 ;;
esac

# Rosetta reports x64 on Apple Silicon; the host CPU is what the binary runs on.
if [ "$os" = "darwin" ] && [ "$arch" = "x64" ]; then
    rosetta_flag=$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)
    [ "$rosetta_flag" = "1" ] && arch="arm64"
fi

# Git Bash and MSYS2 run as emulated x64 on Windows ARM64, so uname reports
# x86_64. The uname suffix and PROCESSOR_IDENTIFIER carry the host truth.
if [ "$os" = "windows" ] && [ "$arch" = "x64" ]; then
    if [[ "$raw_os" == *-ARM64 || "${PROCESSOR_IDENTIFIER:-}" == ARM* ]]; then
        arch="arm64"
    fi
fi

is_musl=false
if [ "$os" = "linux" ]; then
    if [ -f /etc/alpine-release ]; then
        is_musl=true
    elif command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; then
        is_musl=true
    fi
fi

# Bun cannot start without AVX2 on x64, so older CPUs get the baseline build.
needs_baseline=false
if [ "$arch" = "x64" ]; then
    case "$os" in
        linux)
            if ! grep -qwi avx2 /proc/cpuinfo 2>/dev/null; then
                needs_baseline=true
            fi
            ;;
        darwin)
            if [ "$(sysctl -n hw.optional.avx2_0 2>/dev/null || echo 0)" != "1" ]; then
                needs_baseline=true
            fi
            ;;
        windows)
            # Inline C# is a quoting minefield across Git Bash and PowerShell,
            # so write a small script and run it.
            ps_file="${TMPDIR:-/tmp}/fang_avx2_$$.ps1"
            cat > "$ps_file" <<'PS1'
Add-Type -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(int ProcessorFeature);' -Name Kernel32 -Namespace Win32
if ([Win32.Kernel32]::IsProcessorFeaturePresent(40)) { 'true' } else { 'false' }
PS1
            ps_win=$(cygpath -w "$ps_file" 2>/dev/null || echo "$ps_file")
            out=""
            if command -v powershell.exe >/dev/null 2>&1; then
                out=$(powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$ps_win" 2>/dev/null || true)
            elif command -v pwsh >/dev/null 2>&1; then
                out=$(pwsh -NoProfile -NonInteractive -File "$ps_win" 2>/dev/null || true)
            fi
            rm -f "$ps_file"
            out=$(echo "$out" | tr -d '\r' | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')
            if [ "$out" != "true" ] && [ "$out" != "1" ]; then
                needs_baseline=true
            fi
            ;;
    esac
fi

missing_cpu=""
if [ "$arch" = "x64" ]; then
    if [ "$os" = "linux" ]; then
        cpu_flags=$(grep -m1 '^flags' /proc/cpuinfo 2>/dev/null || true)
        if [ -n "$cpu_flags" ] && { ! grep -qw sse4_2 <<<"$cpu_flags" || ! grep -qw popcnt <<<"$cpu_flags"; }; then
            missing_cpu="SSE4.2 and POPCNT (Intel Nehalem, AMD Bulldozer or newer)"
        fi
    fi
    if [ "$os" = "darwin" ] && [ "$(sysctl -n hw.optional.avx1_0 2>/dev/null || true)" = "0" ]; then
        missing_cpu="AVX (Intel Sandy Bridge or newer)"
    fi
fi
if [ -n "$missing_cpu" ]; then
    print_message error "This CPU is not supported: Fang needs an x86-64 CPU with $missing_cpu."
    exit 1
fi

target="$os-$arch"
[ "$needs_baseline" = "true" ] && target="$target-baseline"
[ "$is_musl" = "true" ] && target="$target-musl"

if [ "$print_target" = "true" ]; then
    echo "$target"
    exit 0
fi

case "$os" in
    linux) archive_ext="tar.gz" ;;
    *) archive_ext="zip" ;;
esac

# ============================================================================
# Install
# ============================================================================

mkdir -p "$INSTALL_DIR"
installed_binary="$APP"
[ "$os" = "windows" ] && installed_binary="$APP.exe"

install_tmp_dir=""
cleanup() {
    if [ -n "${install_tmp_dir:-}" ]; then
        rm -rf "$install_tmp_dir"
        install_tmp_dir=""
    fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

install_file() {
    local source=$1
    cp "$source" "$INSTALL_DIR/$installed_binary"
    chmod 755 "$INSTALL_DIR/$installed_binary"
}

if [ -n "$binary_path" ]; then
    if [ ! -f "$binary_path" ]; then
        print_message error "Error: binary not found at $binary_path"
        exit 1
    fi
    specific_version="local"
    install_file "$binary_path"
else
    if [[ -n "$requested_version" ]]; then
        requested_version="${requested_version#v}"
        specific_version=$requested_version
        base_url="$GITHUB/$REPO/releases/download/v$specific_version"
    else
        specific_version="latest"
        # /releases/latest/download avoids the rate-limited GitHub API.
        base_url="$GITHUB/$REPO/releases/latest/download"
    fi

    filename="$APP-$target.$archive_ext"
    url="$base_url/$filename"
    sums_url="$base_url/SHA256SUMS"

    install_tmp_dir="${TMPDIR:-/tmp}/fang_install_$$"
    mkdir -p "$install_tmp_dir"

    print_message info "\n${MUTED}Installing ${NC}$APP ${MUTED}version: ${NC}$specific_version ${MUTED}($target)${NC}"

    if ! command -v curl >/dev/null 2>&1; then
        print_message error "Error: curl is required."
        exit 1
    fi

    if [ -t 2 ]; then
        curl -fL --connect-timeout 10 --progress-bar "$url" -o "$install_tmp_dir/$filename"
        curl -fsSL --connect-timeout 10 "$sums_url" -o "$install_tmp_dir/SHA256SUMS" || true
    else
        curl -fsSL --connect-timeout 10 "$url" -o "$install_tmp_dir/$filename"
        curl -fsSL --connect-timeout 10 "$sums_url" -o "$install_tmp_dir/SHA256SUMS" || true
    fi

    # Verify against the release's SHA256SUMS when both are available.
    expected=""
    if [ -f "$install_tmp_dir/SHA256SUMS" ]; then
        expected=$(grep " $filename\$" "$install_tmp_dir/SHA256SUMS" | awk '{print $1}' | head -n 1 || true)
    fi
    if [ -z "$expected" ]; then
        print_message info "${MUTED}Warning: no checksum published for $filename; skipping verification.${NC}"
    else
        actual=""
        if command -v sha256sum >/dev/null 2>&1; then
            actual=$(sha256sum "$install_tmp_dir/$filename" | awk '{print $1}')
        elif command -v shasum >/dev/null 2>&1; then
            actual=$(shasum -a 256 "$install_tmp_dir/$filename" | awk '{print $1}')
        elif command -v certutil >/dev/null 2>&1; then
            actual=$(certutil -hashfile "$install_tmp_dir/$filename" SHA256 | sed -n 2p | tr -d ' \r' | tr '[:upper:]' '[:lower:]')
        fi
        if [ -z "$actual" ]; then
            print_message info "${MUTED}Warning: no SHA256 tool found; skipping verification.${NC}"
        elif [ "$actual" != "$expected" ]; then
            print_message error "Error: checksum mismatch for $filename"
            exit 1
        fi
    fi

    if [ "$archive_ext" = "tar.gz" ]; then
        tar -xzf "$install_tmp_dir/$filename" -C "$install_tmp_dir"
    elif command -v unzip >/dev/null 2>&1; then
        unzip -q "$install_tmp_dir/$filename" -d "$install_tmp_dir"
    elif [ "$os" = "windows" ] && command -v powershell.exe >/dev/null 2>&1; then
        powershell.exe -NoProfile -NonInteractive -Command \
            "Expand-Archive -LiteralPath '$(cygpath -w "$install_tmp_dir/$filename")' -DestinationPath '$(cygpath -w "$install_tmp_dir")' -Force"
    else
        tar -xf "$install_tmp_dir/$filename" -C "$install_tmp_dir"
    fi

    # The archive layout is release-defined: prefer known locations, then
    # fall back to the first matching executable anywhere in the tree.
    source_binary=""
    for candidate in \
        "$install_tmp_dir/package/bin/$installed_binary" \
        "$install_tmp_dir/bin/$installed_binary" \
        "$install_tmp_dir/$installed_binary"; do
        if [ -f "$candidate" ]; then
            source_binary=$candidate
            break
        fi
    done
    if [ -z "$source_binary" ]; then
        source_binary=$(find "$install_tmp_dir" -type f -name "$installed_binary" | head -n 1)
    fi
    if [ -z "$source_binary" ]; then
        print_message error "Error: $installed_binary not found in $filename"
        exit 1
    fi
    install_file "$source_binary"
fi

# ============================================================================
# PATH
# ============================================================================

path_added=false
add_to_path() {
    local config_file=$1
    local command=$2

    if grep -Fxq "$command" "$config_file" 2>/dev/null; then
        print_message info "${MUTED}Already in $config_file, skipping write.${NC}"
    elif [[ -w $config_file ]]; then
        printf '\n# fang\n%s\n' "$command" >> "$config_file"
        path_added=true
        print_message info "${MUTED}Added ${NC}$INSTALL_DIR ${MUTED}to \$PATH in ${NC}$config_file"
    else
        print_message info "${MUTED}Manually add this to $config_file:${NC}"
        print_message info "  $command"
    fi
}

XDG_CONFIG_HOME=${XDG_CONFIG_HOME:-$HOME/.config}
current_shell=$(basename "${SHELL:-sh}")
case $current_shell in
    fish) config_files="$HOME/.config/fish/config.fish" ;;
    zsh) config_files="${ZDOTDIR:-$HOME}/.zshrc ${ZDOTDIR:-$HOME}/.zshenv $XDG_CONFIG_HOME/zsh/.zshrc $XDG_CONFIG_HOME/zsh/.zshenv" ;;
    bash) config_files="$HOME/.bashrc $HOME/.bash_profile $HOME/.profile $XDG_CONFIG_HOME/bash/.bashrc $XDG_CONFIG_HOME/bash/.bash_profile" ;;
    ash|sh) config_files="$HOME/.ashrc $HOME/.profile /etc/profile" ;;
    *) config_files="$HOME/.bashrc $HOME/.bash_profile $XDG_CONFIG_HOME/bash/.bashrc $XDG_CONFIG_HOME/bash/.bash_profile" ;;
esac

if [ "$no_modify_path" != "true" ]; then
    config_file=""
    for file in $config_files; do
        if [[ -f $file ]]; then config_file=$file; break; fi
    done

    # A fresh macOS account has no ~/.zshrc; create the shell's main file.
    if [[ -z $config_file ]]; then
        case $current_shell in
            zsh) new_config_file="${ZDOTDIR:-$HOME}/.zshrc" ;;
            fish) new_config_file="$HOME/.config/fish/config.fish" ;;
            *) new_config_file="" ;;
        esac
        if [[ -n $new_config_file ]] && mkdir -p "$(dirname "$new_config_file")" 2>/dev/null && touch "$new_config_file" 2>/dev/null; then
            config_file=$new_config_file
        fi
    fi

    if [[ -z $config_file ]]; then
        print_message info "${MUTED}No config file found for $current_shell. Add to PATH manually:${NC}"
        print_message info "  export PATH=$INSTALL_DIR:\$PATH"
    elif [[ ":$PATH:" != *":$INSTALL_DIR:"* ]]; then
        case $current_shell in
            fish) add_to_path "$config_file" "fish_add_path $INSTALL_DIR" ;;
            *) add_to_path "$config_file" "export PATH=$INSTALL_DIR:\$PATH" ;;
        esac
    fi
fi

if [ -n "${GITHUB_ACTIONS-}" ] && [ "${GITHUB_ACTIONS}" = "true" ]; then
    echo "$INSTALL_DIR" >> "$GITHUB_PATH"
    print_message info "${MUTED}Added $INSTALL_DIR to \$GITHUB_PATH${NC}"
fi

printf '\n'
printf '%s\n' "${MUTED}Fang ${NC}$specific_version${MUTED} installed to ${NC}$INSTALL_DIR/$installed_binary"
printf '\n'
if [[ $path_added == "true" ]]; then
    echo -e "exec \$SHELL   ${MUTED}# Reload PATH (or open a new terminal)${NC}"
fi
echo -e "cd <project>  ${MUTED}# Open a directory${NC}"
echo -e "$APP           ${MUTED}# Run the CLI${NC}"
echo -e ""
