#!/usr/bin/env bash
# render-homebrew.sh <sign-macos dir> <build-archives dir> <tap dir>: writes Formula fang-v2.rb with the
# hashes of the signed macOS and the Linux archives.
. "$(dirname "$0")/lib.sh"

macos=$1 archives=$2 tap=$3
sum() { sha256 "$1" | cut -c1-64; }
base="https://fang.ai/files/bin/$FANG_VERSION"
cat > "$tap/fang-v2.rb" <<FORMULA
# typed: false
# frozen_string_literal: true

class FangV2 < Formula
  desc "Fang V2 - the AI coding agent for the terminal"
  homepage "https://github.com/anomalyco/fang"
  version "$FANG_VERSION"
  license "MIT"

  depends_on "ripgrep"
  conflicts_with "fang", because: "both install a Fang binary"

  on_macos do
    if Hardware::CPU.arm?
      url "$base/fang-darwin-arm64.zip"
      sha256 "$(sum "$macos/fang-darwin-arm64.zip")"
    else
      url "$base/fang-darwin-x64-baseline.zip"
      sha256 "$(sum "$macos/fang-darwin-x64-baseline.zip")"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "$base/fang-linux-arm64.tar.gz"
      sha256 "$(sum "$archives/fang-linux-arm64.tar.gz")"
    else
      url "$base/fang-linux-x64-baseline.tar.gz"
      sha256 "$(sum "$archives/fang-linux-x64-baseline.tar.gz")"
    end
  end

  def install
    bin.install "fang"
  end
end
FORMULA
cat "$tap/fang-v2.rb"
