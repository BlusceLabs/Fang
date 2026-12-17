# Development image for the Fang CLI. Not a release image: published
# artifacts are built by the product monorepo's Docker pipeline.
#
#   docker build -t fang .
#   docker run --rm -it -v fang-data:/data fang
#   docker run --rm fang -p "list the files in this directory"
#   docker run --rm -it -v fang-data:/data -v ./skills:/app/skills fang
#
# skills/ and crates/ are excluded from the build context (see
# .dockerignore); mount skills/ at runtime if you need them.
#
# Pinned by the multi-arch index digest, not just the tag: the tag alone
# would let the base drift under the Bun version package.json pins.
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS deps
WORKDIR /app
# Dependencies first, so a source change reuses the install layer. The
# prepare script (git hooks) no-ops without a git checkout, but it and the
# file: packages must be present for bun install to resolve them.
COPY package.json bun.lock ./
COPY packages/ ./packages/
COPY scripts/install-git-hooks.ts ./scripts/
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile

FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# All writable state (sessions, settings, secrets, tool caches) lives on the
# volume; HOME points there too so child tools have a writable home.
ENV HOME=/data
ENV FANG_CONFIG_DIR=/data/.fang
RUN mkdir -p /data/.fang && chown -R 1000:1000 /data && chown 1000:1000 /app
VOLUME ["/data"]

# Run unprivileged: a numeric user needs no passwd entry. Hardened
# production packaging lives in the monorepo, not here.
USER 1000:1000

# sh, not a direct exec: the entrypoint preflights /data writability, and
# invoking it via sh avoids relying on the exec bit surviving a Windows
# checkout. Extra `docker run` args are forwarded to the CLI.
ENTRYPOINT ["sh", "scripts/docker-entrypoint.sh"]
