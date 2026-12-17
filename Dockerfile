# Development image for the Fang CLI. Not a release image: published
# artifacts are built by the product monorepo's Docker pipeline.
#
#   docker build -t fang .
#   docker run --rm -it -v fang-data:/data fang
#   docker run --rm fang -p "list the files in this directory"
#
# Pinned by the multi-arch index digest, not just the tag: the tag alone
# would let the base drift under the Bun version package.json pins.
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS deps
WORKDIR /app
# Dependencies first, so a source change reuses the install layer. The
# prepare script (git hooks) no-ops without a git checkout.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# All writable state (sessions, settings, secrets, tool caches) lives on the
# volume; HOME points there too so child tools have a writable home.
ENV HOME=/data
ENV FANG_CONFIG_DIR=/data/.fang
RUN mkdir -p /data/.fang && chown -R 1000:1000 /data
VOLUME ["/data"]

# Run unprivileged: a numeric user needs no passwd entry. Hardened
# production packaging lives in the monorepo, not here.
USER 1000:1000

ENTRYPOINT ["bun", "src/entrypoints/cli.tsx"]
