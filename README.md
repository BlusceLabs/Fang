# Fang

**Terminal-based AI coding agent.** Fang is a TypeScript app (Ink/React TUI) that runs on
[Bun](https://bun.sh), talks to any provider in the [models.dev](https://models.dev) catalog, and
keeps every session as a resumable JSONL transcript under `~/.fang/`.

This repository is the CLI source. Use it directly (`bun run dev`), as a library, or as the
headless engine (`fang -p`) driven by scripts and SDKs.

## What's inside

| | |
|---|---|
| **A real terminal interface** | Ink TUI with streaming output, slash-command completion, history search, interrupt-and-redirect, and a fullscreen layout. |
| **Any model** | Anthropic, OpenAI, Google, Bedrock, Vertex, Azure and every OpenAI-compatible endpoint. Set `FANG_PROVIDER`/`FANG_MODEL` or pick one on the login screen. |
| **Tools** | File read/write/edit, glob and grep, Bash and PowerShell, web fetch/search, MCP tools, task agents and more - each governed by the permission system. |
| **Skills and commands** | Bundled skills and slash commands, user skills from `~/.fang/skills/`, and plugin-provided ones. |
| **Memory and context** | `FANG.md` context files, project memory notes, automatic and manual compaction, and session search across past conversations. |
| **Sessions** | JSONL transcripts, `--resume`/`--continue`, fork and branch, per-session cost and usage tracking, and a write lease so two processes never corrupt one transcript. |
| **Background work** | Background tasks, a daemon supervisor with worker kinds, a cron scheduler, and the Remote Control bridge. |
| **Parallel agents** | Subagents (foreground or forked) and in-process teammates with isolated async context, plus git worktree isolation for parallel checkouts. |
| **Safe by default** | Permission modes and approval prompts, sandbox integration, a secret store with redaction, and credential-stripped subprocess environments. |
| **Native helpers** | An optional zero-dependency Rust crate (`crates/fang-utils`) for fast ANSI-aware text measurement, loaded over Bun FFI with a TypeScript fallback. |

## Requirements

- [Bun](https://bun.sh) 1.1+ (CI pins the version in `packageManager`)
- Optional: a Rust toolchain for the native helper (`cargo`)

## Setup

```bash
bun run setup       # install dependencies (+ optional native helper)
bun run dev         # run the CLI from source
```

On Windows, `bun run setup:windows` does the same from PowerShell without needing Git Bash.

## Common commands

```bash
bun run start              # same as dev: run the CLI
bun run dev dashboard      # local web dashboard: sessions, secrets, chat
bun run typecheck          # the type gate
bun run check              # every scripts/check-*.ts, discovered from the tree
bun run sandbox -- <cmd>    # run a command against a throwaway Fang home
bun run build:docs         # render docs/*.mdx into docs/dist
bun run build:rust         # build the optional native helper
bun run release            # npm publish path: gates + pack dry-run (--publish to publish)
bun run generate:sdk-types # regenerate SDK types
```

`bun install` also points git at the checked-in hooks in `.githooks/` (shim check and
rustfmt before a commit; typecheck and the check suite before a push). Set
`FANG_SKIP_HOOKS=1` to bypass them.

## Documentation

| Document | What it covers |
|---|---|
| [docs/getting-started.mdx](docs/getting-started.mdx) | Requirements, setup, first run |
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

- `src/` - application source; CLI entry `src/entrypoints/cli.tsx`
- `packages/` - local `file:` dependencies
- `crates/fang-utils/` - optional native helper
- `scripts/` - setup, checks and maintenance scripts
- `docs/` - MDX documentation

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Every pull request must reference an existing issue.
[AGENTS.md](AGENTS.md) documents the repository layout and conventions.
