#!/bin/sh
# Container entrypoint: preflight, then run the CLI.
#
# Runs as the unprivileged user (see Dockerfile), so a /data volume left
# root-owned by an earlier run cannot be repaired here. Fail early with the
# exact fix instead of an EACCES deep inside the CLI.
set -e

if [ ! -w /data ]; then
  echo "fang: /data is not writable by uid $(id -u); the volume was likely created by root." >&2
  echo "fang: repair it with:" >&2
  echo "fang:   docker run --rm -v <volume>:/data --user root --entrypoint chown fang -R 1000:1000 /data" >&2
  exit 1
fi

exec bun src/entrypoints/cli.tsx "$@"
