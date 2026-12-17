# Contributing to Fang

Thanks for helping improve Fang.

## Issue first policy

Every pull request must reference an existing issue. Open an issue describing the bug or
feature first, then add `Closes #<number>` (or `Fixes #<number>`) to the pull request
description.

## Pull requests

Use the template in [.github/pull_request_template.md](.github/pull_request_template.md):

- Describe what changed and why it works.
- Check at least one "Type of change" box and both checklist items.
- Keep unrelated changes out of the pull request.
- Explain how you verified the change.

Maintainers review pull requests; non-compliant ones may be labeled `needs:compliance` and
closed automatically after 72 hours without an update.

### PR titles

Use a conventional-commit style title:

- `feat:` or `feat(scope):` new feature
- `fix:` or `fix(scope):` bug fix
- `docs:` or `docs(scope):` documentation
- `chore:` or `chore(scope):` maintenance
- `refactor:` or `refactor(scope):` refactoring
- `test:` or `test(scope):` tests

## Development

Fang is a TypeScript app built and run with [Bun](https://bun.sh). Use
`bun run setup` from bash (Git Bash on Windows) or `bun run setup:windows`
from PowerShell.

```sh
bun run setup       # install dependencies (+ optional native helper)
bun run typecheck   # required before opening a pull request
bun run dev         # run the CLI from source
```

`bun install` points git at the checked-in hooks in `.githooks/` (pre-commit:
generated-shim check and rustfmt on staged files; pre-push: typecheck and
`bun run check`). Set `FANG_SKIP_HOOKS=1` to bypass them.

`bun run sandbox -- <command>` runs a command against a throwaway Fang home
(`--keep` preserves it), so experiments never touch your real `~/.fang`.

There is no test suite in this checkout yet, so `bun run typecheck` is the gate. Match the
style of the surrounding code and update documentation when behavior changes.
