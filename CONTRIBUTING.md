# Contributing to Fang

Thanks for helping improve Fang.

## Issue first policy

Every pull request must reference an existing issue. Open an issue describing the bug or
feature first, then add `Closes #<number>` (or `Fixes #<number>`) to the pull request
description.

Maintainers review pull requests; non-compliant ones may be labeled `needs:compliance` and
closed automatically after 72 hours without an update.

## Search first

Before building, search both open and merged issues and pull requests for your topic or
error symptom - the duplicate check happens at review time, after the work is done:

```bash
gh search issues --repo BlusceLabs/Fang "<your terms>"
gh search prs --repo BlusceLabs/Fang --state all "<your terms>"
```

Also search the source: the issue tracker lags the code, and many requested features
already exist in-tree.

## Contribution priorities

1. **Bug fixes** - crashes, incorrect behavior, data loss.
2. **Cross-platform compatibility** - Windows is a first-class dev platform here, not an
   afterthought; macOS, Linux and WSL matter too.
3. **Security hardening** - see [SECURITY.md](SECURITY.md).
4. **Performance and robustness** - error handling, graceful degradation, bounded work.
5. **Features** - tools, skills, commands, UI.
6. **Documentation** - fixes, clarifications, examples.

## Where should it live?

- **A skill** when the capability is instructions plus existing tools (file, shell, web,
  MCP). Skills are cheap to iterate and need no build changes.
- **A tool** when it needs end-to-end integration: API keys, binary or streaming data,
  logic that must run exactly the same way every time (see below).
- **A plugin** when it integrates a third-party product. Core should expose generic hooks
  and `ctx.register_*` surfaces instead of special-casing one vendor. Standalone plugins
  are distributed through the marketplace.
- **A command** when it's a slash command or CLI surface over existing behavior.

## Development

Fang is a TypeScript app built and run with [Bun](https://bun.sh). Use
`bun run setup` from bash (Git Bash on Windows) or `bun run setup:windows`
from PowerShell.

```sh
bun run setup       # install dependencies (+ optional native helper)
bun run typecheck   # required before opening a pull request
bun run dev         # run the CLI from source
bun run check       # every scripts/check-*.ts check
```

`bun install` points git at the checked-in hooks in `.githooks/` (pre-commit:
generated-shim check and rustfmt on staged files; pre-push: typecheck and
`bun run check`). Set `FANG_SKIP_HOOKS=1` to bypass them.

`bun run sandbox -- <command>` runs a command against a throwaway Fang home
(`--keep` preserves it), so experiments never touch your real `~/.fang`.

For shell activation of this checkout (`source ./scripts/activate.sh`, fish, or
`. .\scripts\activate.ps1`), see the scripts' headers.

## Code style

- **TypeScript, ESM, strict.** Imports use `.js` specifiers for local files
  (`import { x } from './y.js'`). `tsconfig.json` enables `strict`,
  `verbatimModuleSyntax` (use `import type` for types) and
  `noFallthroughCasesInSwitch`.
- **Match the surrounding file.** This tree mixes semicolon and non-semicolon
  files; a new file follows the convention of the files beside it.
- **Comments explain intent, trade-offs and API quirks** - not what the code
  does. `// increment counter` adds nothing.
- **Error handling**: catch specific errors where you can; log unexpected ones
  with their stack (`logForDebugging`, `logError`). A broad catch that logs
  must keep the traceback.
- **Error messages name the cause and the remediation**, never just the
  symptom: a missing key is "no API key configured - set `FANG_API_KEY`", not
  "authentication error".
- **Avoid sync I/O on hot paths.** Sync fs calls block the whole event loop;
  `src/utils/slowOperations.ts` wraps the ones that remain, and
  `writeFileSync_DEPRECATED` exists precisely to make new uses visible.
- **Never log secrets.** Values from the secret store are redacted before they
  reach a log or the transcript; new log writers go through
  `src/utils/logRedaction.ts`.
- **Keep modules leaf-safe where the comment says so.** Some utils (e.g.
  `src/ink/stringWidth.ts`, `src/utils/intl.ts`) are imported by everything;
  don't add heavy imports to them.

## Cross-platform notes

Fang runs on Linux, macOS, Windows and WSL. Assume any platform can hit your
code path.

- Use `path.join`, never string concatenation with `/`.
- Windows ignores POSIX modes (`0o700` is not enforced on NTFS). For real
  protection use ACLs; for tests, don't assert on mode bits there.
- Symlinks and junctions need Developer Mode or elevation on Windows.
  `readdir` reports a junction as a symlink, and `fs.rm` removes the link
  without touching its target - so prune links instead of descending through
  them.
- `process.kill(pid, 0)` is a safe existence check in Bun/Node on Windows
  (unlike Python's `os.kill`), but always treat `EPERM` as "alive".
- `/proc` exists only on Linux; use process APIs instead.
- Unix-domain socket paths are length-limited on POSIX (`~104` bytes on
  macOS, `108` on Linux); Windows uses named pipes.
- Shell scripts that need bash require Git Bash on Windows; prefer Bun APIs
  over shelling out.
- Watch for case-insensitive filesystems, CRLF in generated `.cmd` files,
  OneDrive-redirected known folders, and the 260-character path limit.

## Security and dependencies

Read [SECURITY.md](SECURITY.md) before touching permissions, sandboxing,
subprocess environments, secret handling or install paths. Report
vulnerabilities privately, never in a public issue.

Dependency policy (supply-chain hardening):

- `bun.lock` is committed and is the only dependency authority. `bunfig.toml`
  saves exact versions (`exact = true`) and holds a 14-day release quarantine
  (`minimumReleaseAge`) so a compromised release is normally yanked before it
  can be installed.
- Don't add a range where an exact pin works; a range needs a written reason.
- Lifecycle scripts only run for packages listed in `trustedDependencies`.
  Review a package's scripts before trusting it.
- Pin GitHub Actions by full commit SHA with a version comment
  (`uses: owner/action@<sha>  # vX.Y.Z`).

## Adding a tool

Tools live in `src/tools/<Name>Tool/` as a class implementing the `Tool`
contract from `src/Tool.ts` (`name`, `inputSchema`, `call`, `description`,
permission and concurrency methods), with optional `prompt.ts`, `constants.ts`
and a UI component. Register it in `src/tools.ts`.

Non-trivial behavior gets a `scripts/check-<feature>.ts` check in the style of
the existing ones (fixtures, assertions, exit code 1 on failure) - the check
runner discovers it automatically.

## Adding a skill or command

- File-based skills are `SKILL.md` files with YAML frontmatter (`description`,
  `when_to_use`, `paths`, `allowed-tools`, `hooks`, `shell`, ...), parsed by
  `src/utils/frontmatterParser.ts` and loaded by `src/skills/loadSkillsDir.ts`.
  Keep `description` one short sentence, reference Fang tools by their real
  names (`read_file`, `shell`, `web_fetch`), and include a verification step.
- Bundled skills are TypeScript modules under `src/skills/bundled/`.
- Slash commands live in `src/commands/<name>/` and are registered in
  `src/commands.ts`.

## Pull requests

### Branch naming

```
fix/description        # Bug fixes
feat/description       # New features
docs/description       # Documentation
refactor/description   # Code restructuring
```

### Before submitting

1. `bun run typecheck` - required.
2. `bun run check` - the offline check suite CI runs.
3. Exercise the changed path manually (`bun run dev`, or `bun run sandbox` for
   anything that writes state).
4. Consider every platform if you touched file I/O, process management or
   terminal handling.
5. Keep the PR focused: one logical change per PR.

### PR description

Use the template in [.github/pull_request_template.md](.github/pull_request_template.md):

- Describe what changed and why it works.
- Check at least one "Type of change" box and both checklist items.
- Explain how you verified the change.
- Reference the issue.

### PR titles and commits

Use conventional-commit style (`type(scope): description`):

- `feat:` or `feat(scope):` new feature
- `fix:` or `fix(scope):` bug fix
- `docs:` or `docs(scope):` documentation
- `chore:` or `chore(scope):` maintenance
- `refactor:` or `refactor(scope):` refactoring
- `test:` or `test(scope):` tests

Scopes name the area: `cli`, `tools`, `skills`, `bridge`, `daemon`, `agent`,
`install`, `security`, ...

## Reporting issues

Open a [GitHub issue](https://github.com/BlusceLabs/Fang/issues) with the OS,
`fang --version`, the Bun version, a full error output, and reproduction
steps. Security problems go through the private channel in
[SECURITY.md](SECURITY.md).
