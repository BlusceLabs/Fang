# Project instructions

- This project is **Fang**. In user-facing text (docs, issue templates, config, labels, links), always use Fang branding — never OpenCode names or links.

**Never give up on the right solution.**

## What this repo is

Fang is a terminal-based AI coding agent: a TypeScript app (Ink/React TUI) run with Bun. This checkout contains the CLI source only, not the full product monorepo. It is extended through plugins and skills, not by growing the core.

- Default branch: `main` (origin: `BlusceLabs/Fang`).
- Package manager: Bun (`bun.lock`, `packageManager` in `package.json`).

## Invariants

Two shape almost every design decision; use them when reviewing a change:

- **Per-conversation prompt caching is sacred.** Mutating past context, swapping toolsets, reloading memories or rebuilding the system prompt mid-conversation breaks the cached prefix and multiplies the user's cost. The one exception is context compression. Commands that change system-prompt state defer to the next session unless they offer an explicit opt-in.
- **The core is a narrow waist.** Every tool is sent on every API call, so the bar for a new *core* tool is high. New capability should arrive as a CLI command + skill, a plugin, or an MCP server first.

## Contribution rubric

Wanted: real bug fixes (repro on `main`, the exact line, the whole class including sibling paths); features at the edges wired into existing UX; god-file → module refactors; behaviour-contract tests with sandboxed state.

Rejected even when well-built: hooks with no concrete consumer; a new core tool when shell + file tools or a skill already does the job; change-detector tests; plugins that touch core files; outbound telemetry without an opt-in gate; unused config keys.

**Before calling it a bug**, verify the claim *and* the intent (`git log -p -S "<symbol>"`): an isolation is often the design and an absence can be load-bearing. A fix that cannot point to the line where the bug manifests has an unverified premise.

**Footprint ladder** (take the highest rung that solves it): extend existing code → CLI command + skill → plugin → MCP server → new core tool (only when fundamental, broadly useful, and unreachable otherwise).

**Security:** `SECURITY.md` is the scope authority. A §3.1 finding goes private (GitHub Security Advisories), never into a public issue, PR, commit or comment; §3.2 hardening is ordinary public work.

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
- `bun run setup` (bash/Git Bash) / `bun run setup:windows` (PowerShell) — prepare a clone.
- `bun run sandbox -- <cmd>` — run against a throwaway Fang home.
- `bun run build:rust` / `bun run build:docs` — optional native helper and docs builds.
- `bun run generate:sdk-types`, `bun run scan:missing-imports` — maintenance tasks.

## Rules that apply everywhere

- **No defensive clutter:** no wrappers around code that cannot fail, no flags nobody sets, no dead code wired in without proof. Comments keep the WHY, cut the WHAT.
- **Never hardcode `~/.fang`:** use `getFangConfigHomeDir()` for paths and settings (`src/utils/envUtils.ts`). A context-local home override exists for per-activity scoping; it never mutates `process.env`.
- **Process identity** is never inferred from argv substrings: use `src/utils/processIdentity.ts` and `src/utils/genericProcessUtils.ts`.
- **Platform facts** go through `src/utils/platform.ts`, `which.ts`, `windowsPaths.ts` and `path.ts`; Windows is first-class (Git Bash is required for bash-only scripts).
- **Dependencies:** `bun.lock` is the authority. `bunfig.toml` saves exact pins and holds a 14-day release quarantine; a range needs a written reason. Lifecycle scripts only run for `trustedDependencies`. GitHub Actions are pinned by full SHA.
- **TypeScript:** ESM with `.js` specifiers, `import type` for types (`verbatimModuleSyntax`), no switch fallthrough. Match the surrounding file's semicolon style. Table-driven dispatch over condition ladders; `interface` for props and shared shapes.
- **Internal moves:** update every reference in the same change. Shims under `src/compat/` exist only for *outside* importers (old running processes, pinned plugins), carry a removal version, and are never used by in-tree code.
- **A new settings key or slash command ships with its docs** (`docs/*.mdx`).
- **Checks are the test suite:** `scripts/check-*.ts`, behaviour contracts over source-reading tests. Sandbox `FANG_CONFIG_DIR` (and `HOME` where relevant) in a temp dir; never write to the real `~/.fang`; skip cleanly when a platform or toolchain is absent. OS-specific code runs on that OS.
- **Commits and PRs:** conventional titles (`fix(cli): ...`), one logical change per PR, rebase before merging.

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

## Routing table

| Area | Read |
|---|---|
| `src/entrypoints/`, `src/main.tsx` | `docs/getting-started.mdx`, `CONTRIBUTING.md` |
| `src/tools/` | `docs/tools.mdx`; tool catalog and permissions |
| `src/utils/permissions/`, sandbox | `docs/policies.mdx`, `SECURITY.md` |
| `src/services/`, `src/bridge/` | `docs/providers.mdx`; provider and remote-control code |
| `src/skills/` | bundled skills; `src/commands.ts` for slash commands |
| `src/utils/` | `src/utils/AGENTS.md`; shared helpers (three tests before adding one) |
| `web/` | `web/AGENTS.md`; the local dashboard |
| `crates/fang-utils/` | `rustfmt.toml`, `clippy.toml`, `Cargo.toml` `[lints]` |
| `scripts/` | setup, checks and maintenance scripts; each check's header says what it covers |
| `docs/` | MDX docs, built by `bun run build:docs` |
| `.github/` | this file's `.github notes` above |
| Security reports | `SECURITY.md` |

PR workflow: `CONTRIBUTING.md`.

## Housekeeping

- Do not commit scratch output (`tsc*.txt` typecheck dumps, `missing-imports.txt`); it is gitignored.
- Keep the working tree free of unrelated changes and match the style of surrounding code.
