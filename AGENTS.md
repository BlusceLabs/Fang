# Project instructions

- This project is **Fang**. In user-facing text (docs, issue templates, config, labels, links), always use Fang branding — never OpenCode names or links.

## What this repo is

Fang is a terminal-based AI coding agent: a TypeScript app (Ink/React TUI) run with Bun. This checkout contains the CLI source only, not the full product monorepo.

- Default branch: `main` (origin: `BlusceLabs/Fang`).
- Package manager: Bun (`bun.lock`, `packageManager` in `package.json`).

## Layout

- `src/` — application source; CLI entry `src/entrypoints/cli.tsx`, main `src/main.tsx`.
- `packages/` — local `file:` dependencies (fang-for-chrome-mcp, computer-use-*, color-diff-napi).
- `crates/fang-utils/` — optional Rust helper for text measurement; `src/services/rust/fangUtils.ts`
  bridges to it over Bun FFI and falls back to TypeScript when the native library is absent.
- `docs/` — MDX docs (built to `docs/dist` by `scripts/build-docs.mjs`).
- `scripts/` — maintenance scripts (SDK type generation, missing-import scan, checks).
- `.github/` — CI, issue/PR templates, and inherited release tooling (see below).

## Commands

- `bun install`
- `bun run dev` / `bun run start` — run the CLI from source.
- `bun run typecheck` — the gate; run it before finishing any change.
- `bun run check` — runs every `scripts/check-*.ts` discovered in the tree (the two network
  checks are excluded by default; `--all` includes them); CI runs it, so run it too.
  `bun run check:repo-map` runs just the RepoMap one.
- `bun run build:rust` / `bun run build:docs` — optional native helper and docs builds.
- `bun run generate:sdk-types`, `bun run scan:missing-imports` — maintenance tasks.

There is no test framework in this checkout; `scripts/check-*.ts` are the checks, and
`check:repo-map` is wired into CI.

## .github notes

- `check.yml` is the active CI: it typechecks on pushes and pull requests to `main`.
- The release, deploy, bot, desktop, Rust (`*-rs`), nix and engines workflows are inherited
  from the full product monorepo. They are dormant here because the code they build is not in
  this checkout; do not re-enable or "repair" them unless the full monorepo is present.
  `check-test.yml`, `triage-close-issues.yml` and `triage-close-prs.yml` have their automatic
  triggers disabled for the same reason.
- Triage automation uses these repository labels: `contributor`, `needs:title`, `needs:issue`,
  `needs:compliance`, `slop` (already created).
- `.github/TEAM_MEMBERS` and `CODEOWNERS` list the BlusceLabs repo admins (ashessalty,
  MidknightMantra, PolluxxLabs); update them when team membership changes.
- Repo guards compare against `BlusceLabs/Fang`; update them if the repository moves.

## Housekeeping

- Do not commit scratch output (`tsc*.txt` typecheck dumps, `missing-imports.txt`); it is gitignored.
- Keep the working tree free of unrelated changes and match the style of surrounding code.
