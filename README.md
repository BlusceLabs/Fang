# Fang

Terminal AI coding agent. TypeScript (Ink/React TUI) on [Bun](https://bun.sh), talks to any
provider in the [models.dev](https://models.dev) catalog, keeps every session as a resumable
JSONL transcript under `~/.fang/`.

This repository is the CLI source. Run it from a checkout, consume it as a library, or drive
the headless engine (`fang -p`) from scripts and SDKs.

## Install

Prebuilt binaries for Linux (x64/arm64), macOS (x64/arm64) and Windows (x64) are published on
[GitHub Releases](https://github.com/BlusceLabs/Fang/releases) with a `SHA256SUMS` next to the
archives. The installers verify that checksum before putting anything on your disk.

```bash
# Linux and macOS
curl -fsSL https://raw.githubusercontent.com/BlusceLabs/Fang/main/scripts/install.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/BlusceLabs/Fang/main/scripts/install.ps1 | iex
```

Both land in `~/.fang/bin`, add it to your PATH, and take the same flags: `--version` to pin a
release, `--binary` for a local build, `--install-dir`, `--no-modify-path`, `--print-target`.
`FANG_INSTALL_DIR` and `FANG_RELEASE_REPO` are the env overrides. See
[docs/getting-started.mdx](docs/getting-started.mdx) for details.

Running from source instead:

```bash
bun run setup       # dependencies (+ optional native helper)
bun run dev         # run the CLI from a checkout
```

On Windows, `bun run setup:windows` does the same from PowerShell without Git Bash.

## Updates

A release binary checks GitHub on every start and every 30 minutes, and swaps itself in place
after verifying the new archive's checksum. `fang update` runs the same check on demand. The
`autoUpdatesChannel` setting picks between `latest` (includes prereleases) and `stable`.
Checks ride the `/releases/latest` redirect and the releases Atom feed — not the REST API —
so an always-on check never burns the anonymous rate limit.

## What's inside

| | |
|---|---|
| **A real terminal interface** | Ink TUI with streaming output, slash-command completion, history search, interrupt-and-redirect, and a fullscreen layout. |
| **Any model** | Anthropic, OpenAI, Google, Bedrock, Vertex, Azure and every OpenAI-compatible endpoint. Set `FANG_PROVIDER`/`FANG_MODEL` or pick one on the login screen. |
| **Tools** | File read/write/edit, glob and grep, Bash and PowerShell, web fetch/search, MCP tools, task agents and more — each governed by the permission system. |
| **Skills and commands** | Bundled skills and slash commands, user skills from `~/.fang/skills/`, and plugin-provided ones. |
| **Memory and context** | `FANG.md` context files, project memory notes, automatic and manual compaction, and session search across past conversations. |
| **Sessions** | JSONL transcripts, `--resume`/`--continue`, fork and branch, per-session cost and usage tracking, and a write lease so two processes never corrupt one transcript. |
| **Background work** | Background tasks, a daemon supervisor with worker kinds, a cron scheduler, and the Remote Control bridge. |
| **Parallel agents** | Subagents (foreground or forked) and in-process teammates with isolated async context, plus git worktree isolation for parallel checkouts. |
| **Safe by default** | Permission modes and approval prompts, sandbox integration, a secret store with redaction, and credential-stripped subprocess environments. |
| **Native helpers** | An optional zero-dependency Rust crate (`crates/fang-utils`) for fast ANSI-aware text measurement, loaded over Bun FFI with a TypeScript fallback. |

## Requirements

- [Bun](https://bun.sh) 1.1+ to run from source (CI pins the version in `packageManager`)
- Optional: a Rust toolchain for the native helper (`cargo`)

## Development

```bash
bun run start              # same as dev: run the CLI
bun run dev dashboard      # local web dashboard: sessions, secrets, chat
bun run typecheck          # the type gate: tsc --noEmit
bun run check              # every scripts/check-*.ts, discovered from the tree
bun run sandbox -- <cmd>    # run a command against a throwaway Fang home
bun run build:docs         # render docs/*.mdx into docs/dist
bun run build:rust         # build the optional native helper
bun run release            # npm publish path: gates + pack dry-run (--publish to publish)
bun run generate:sdk-types # regenerate SDK types
```

There is no test framework: `scripts/check-*.ts` are the tests, and `bun run check` is how you
run them (the two network checks are excluded unless you pass `--all`).

`bun install` points git at the checked-in hooks in `.githooks/` (shim check and rustfmt before
a commit; typecheck and the check suite before a push). Set `FANG_SKIP_HOOKS=1` to bypass them.

## Documentation

| Document | What it covers |
|---|---|
| [docs/getting-started.mdx](docs/getting-started.mdx) | Install (release and source), first run |
| [docs/providers.mdx](docs/providers.mdx) | Provider and model configuration |
| [docs/tools.mdx](docs/tools.mdx) | The tool catalog and permissions |
| [docs/dashboard.mdx](docs/dashboard.mdx) | The local web dashboard (`fang dashboard`) |
| [docs/policies.mdx](docs/policies.mdx) | Permission and approval policy |
| [docs/references.mdx](docs/references.mdx) | Referencing files and directories |
| [docs/warming.mdx](docs/warming.mdx) | Prompt-cache warming |
| [AGENTS.md](AGENTS.md) | Repository layout and conventions |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Contribution process and dev workflow |
| [SECURITY.md](SECURITY.md) | Trust model and vulnerability reporting |

## Repository layout

- `src/` — application source; CLI entry `src/entrypoints/cli.tsx`
- `packages/` — local `file:` dependencies
- `crates/fang-utils/` — optional native helper
- `scripts/` — setup, installers, checks and maintenance scripts
- `docs/` — MDX documentation

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Every pull request must reference an existing issue.
[AGENTS.md](AGENTS.md) documents the repository layout and conventions.
