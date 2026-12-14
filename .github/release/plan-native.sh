#!/usr/bin/env bash
# plan-native.sh: decides what release-cli-rs.yml does, from the event, ref and dispatch inputs (INPUT_VERSION,
# INPUT_PUBLISH) only, and writes it to $GITHUB_OUTPUT. INPUT_FANG names the published fang to include, by
# default npm's latest.
#
#   pull_request                        -> 0.0.0-<commit>  signs ad-hoc, publishes nothing
#   dispatch on dev                     -> INPUT_VERSION   signs for real, publishes nothing (a rehearsal)
#   dispatch on dev with INPUT_PUBLISH  -> INPUT_VERSION   signs for real, publishes cli-rs-v<version>, notes required
#
# Dispatches are limited to the GitHub logins listed below (case-insensitive).
. "$(dirname "$0")/lib.sh"

version="0.0.0-$GITHUB_SHA" dry_run=true publish=false
if [ "$GITHUB_EVENT_NAME" != pull_request ]; then
  [ "$GITHUB_EVENT_NAME:$GITHUB_REF" = workflow_dispatch:refs/heads/dev ] || die "$GITHUB_EVENT_NAME on $GITHUB_REF cannot release"
  actor=${GITHUB_TRIGGERING_ACTOR:-${GITHUB_ACTOR:-}}
  if ! (shopt -s nocasematch; [[ "$actor" = thdxr || "$actor" = Hona || "$actor" = rekram1-node || "$actor" = simonklee ]]); then
    die "$actor is not allowed to release fang-native"
  fi
  version=$INPUT_VERSION dry_run=false publish=$INPUT_PUBLISH
  if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || [[ "$version" == 0.0.0-* ]]; then
    die "Invalid version: $version"
  fi
  if gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/cli-rs-v$version" > /dev/null 2>&1; then die "cli-rs-v$version already exists"; fi
  if [ "$publish" = true ] && [ -z "${INPUT_RELEASE_NOTES//[[:space:]]/}" ]; then die "Publishing needs release notes"; fi
fi

fang=${INPUT_FANG:-latest}
if [ "$fang" = latest ]; then
  fang=$(curl -fsS https://registry.npmjs.org/-/package/@fang%2fcli/dist-tags | jq -r .latest)
fi
[[ "$fang" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Not a stable fang release: $fang"
echo "fang-native $version with fang $fang" >> "$GITHUB_STEP_SUMMARY"

{
  echo "version=$version"
  echo "fang=$fang"
  echo "dry_run=$dry_run"
  echo "publish=$publish"
} | tee -a "$GITHUB_OUTPUT"