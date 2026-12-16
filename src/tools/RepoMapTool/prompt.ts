import {
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_FILES,
  MAX_MAX_CHARS,
  MAX_MAX_FILES,
  MIN_MAX_CHARS,
} from '../../services/repoMap/index.js'

export const DESCRIPTION =
  'Map a repository: source files with their top-level symbols, bounded by a file and character budget'

export const REPO_MAP_PROMPT = `Orient yourself in a repository in one call instead of many Glob/Grep rounds.

Returns a compact, deterministic map of source files with their top-level declarations (functions, classes, types), grouped by directory. Use it at the start of work in an unfamiliar tree to decide where to read or search next.

Inputs:
- path: directory to map, relative to the working directory (default: the working directory)
- query: case-insensitive substring filter on file paths, e.g. "secret" or "src/commands". Use it to focus when the tree is large
- max_files: maximum files to include (default ${DEFAULT_MAX_FILES}, max ${MAX_MAX_FILES})
- max_chars: character budget for the returned text (default ${DEFAULT_MAX_CHARS}, max ${MAX_MAX_CHARS})
- refresh: re-walk the tree; the directory walk is otherwise cached for 30 seconds

Coverage:
- Source files for TypeScript/JavaScript, Python, Go, Rust, Ruby, Java, C#, Kotlin, PHP, Swift, C/C++, shell and Lua, plus manifests (package.json, tsconfig.json, pyproject.toml, Cargo.toml, go.mod, ...) and the root README
- Dependency and build directories (node_modules, .git, dist, build, target, vendor, .venv, ...) are skipped, as are symlinks and files over 512 KB
- Selection is spread round-robin across directories (at most 10 files per directory) so the budget covers the whole tree
- Symbols are extracted heuristically from source text: at most 10 per file, top-level declarations only. Absence of a symbol does not prove absence from the file

The tool is read-only. It reads file contents to count lines and extract symbols; it never executes project code and never writes. Follow up with FileRead or Grep for exact contents after choosing targets.`
