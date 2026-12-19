/**
 * Output-pattern failure hints for the terminal tools.
 *
 * After a command fails (non-zero exit), a bounded scan of its output maps to
 * ONE short, actionable recovery hint. Rules: only fires on a non-zero exit;
 * first match wins, patterns ordered by observed frequency; only the first
 * 4,000 characters are scanned so hints key on error headers, not deep
 * context. The hints state the *next action*, in one or two sentences.
 *
 * Masked success is the reverse case: a pipeline or `||` fallback can report
 * exit 0 while the output says the build failed. That is advisory only - the
 * exit code is never changed.
 *
 * Ported from NousResearch/hermes-agent (tools/terminal_hints.py).
 */

const SCAN_CHARS = 4_000

type Hint = (command: string, output: string) => string | undefined

/** A hint that fires when `pattern` matches; `{0}` is the first group. */
function regexHint(
  pattern: RegExp,
  message: string | ((group: string) => string),
): Hint {
  return (_command, output) => {
    const match = pattern.exec(output)
    if (!match) return undefined
    return typeof message === 'string'
      ? message.replaceAll('{0}', match[1] ?? '')
      : message(match[1] ?? '')
  }
}

// Most `command not found` hits are bare `python` on python3-only systems.
const MISSING_COMMAND_HINTS: Record<string, string> = {
  python:
    'This system has no bare `python` - use `python3`, or the project venv\'s interpreter (e.g. .venv/bin/python).',
  pip: 'This system has no bare `pip` - use `pip3`, `python3 -m pip`, or the project venv\'s pip (e.g. .venv/bin/pip).',
}

function missingCommandHint(missing: string): string {
  return (
    MISSING_COMMAND_HINTS[missing] ??
    `\`${missing}\` is not installed or not on PATH. Verify with \`which ${missing}\`; install it or use an absolute path instead of retrying the same command.`
  )
}

// Ordered by frequency - first match wins.
const OUTPUT_HINTS: Hint[] = [
  // gh version drift; gh already prints the valid field list.
  regexHint(
    /Unknown JSON field: "?(\w+)/,
    "The installed gh does not support the JSON field '{0}'. The valid field list is printed in the output above - retry using only fields from that list.",
  ),
  regexHint(
    /^CONFLICT |Automatic merge failed|needs merge/m,
    'Git merge conflict. Do not retry this command. Resolve the conflicted files listed above (edit, then `git add`), then continue (`git rebase --continue` / commit the merge) - or abort with `--abort`.',
  ),
  regexHint(
    /(?:bash: line \d+: |bash: |sh: \d*:? ?)?([\w.+-]+): command not found/,
    missingCommandHint,
  ),
  // Almost always a venv-activation slip, not a missing dependency.
  regexHint(
    /(?:ModuleNotFoundError|ImportError): No module named '?([\w.]+)/,
    "Python cannot import '{0}'. Most often the wrong interpreter is running: activate the project venv (e.g. `source .venv/bin/activate`) or invoke its python directly. Only pip install if the package is genuinely absent from that venv.",
  ),
  regexHint(
    /(?:fatal|error):.*?'([^']+)' already exists/,
    "'{0}' already exists - retrying unchanged will keep failing. Reuse it, choose another name, or delete it first if it is genuinely stale.",
  ),
  regexHint(
    /API rate limit|was submitted too quickly/,
    'GitHub API rate limit hit - immediate retries will keep failing. Continue with other work and retry this operation later.',
  ),
  regexHint(
    /Permission denied|EACCES/,
    'Permission denied. Check ownership/mode of the target path (`ls -la`); prefer a user-writable location. Only escalate to sudo if the task genuinely requires it.',
  ),
]

// Exit-code-only hints for codes with no specific output pattern.
const EXIT_CODE_HINTS: Record<number, string> = {
  126: 'Exit 126: the file was found but is not executable - `chmod +x` it or invoke it via its interpreter (e.g. `bash script.sh`).',
  124: 'Exit 124: the command hit its timeout. Raise the timeout or run it in the background.',
}

// The wrapper may `cd` into the working directory before running the command,
// so a 126 whose last line is that `cd` error means the command never ran: the
// working directory is the problem, not the file. The shell path may start
// with a drive letter and bash localizes "line N: ".
const WRAPPER_CD_FAILURE = /(?:[A-Za-z]:)?[^:\n]*: (?:[^:\n]+ \d+ ?: )?cd: (.+): ([^:\n]+)/

function wrapperCdHint(output: string): string | undefined {
  const lastLine = output.slice(-SCAN_CHARS).trimEnd().split('\n').at(-1) ?? ''
  const match = WRAPPER_CD_FAILURE.exec(lastLine)
  if (!match) return undefined
  return `The command never ran: Fang could not enter its working directory ${match[1]} (${match[2]}) before running it, so a \`cd\` inside the command cannot help. Pass a working directory that exists and is accessible.`
}

// Consumers whose exit status says nothing about the upstream command.
const PASSTHROUGH_CONSUMERS = '(?:tail|head|cat|tee|less|more|wc|sort|uniq)'

// Command shapes that swallow an upstream status, checked in order.
const MASKING_SHAPES: Array<[RegExp, string]> = [
  [
    new RegExp(`(?<!\\|)\\|(?!\\|)\\s*${PASSTHROUGH_CONSUMERS}\\b[^|]*$`),
    'exit_code 0 here is the status of the last pipeline command (tail/head/cat/...), NOT of the command before the pipe - and the output contains failure indicators. Treat this run as FAILED until proven otherwise: re-run the command WITHOUT the pipe to get the real exit code.',
  ],
  [
    /\|\|\s*(?:echo\b|printf\b|true\b|:\s|:$)/,
    'exit_code 0 here is the status of the `||` fallback (echo/true), NOT of the command before it - and the output contains failure indicators. Treat this run as FAILED until proven otherwise: re-run the command bare to get its real exit code.',
  ],
]

const READONLY_HEADS = new Set([
  'grep', 'rg', 'ag', 'find', 'ls', 'cat', 'head', 'tail', 'jq', 'awk',
  'sed', 'strings', 'zcat', 'journalctl', 'dmesg', 'echo', 'printf',
])

// Strong failure shapes keyed to specific tools, so that error-mentioning
// *content* (diffs, logs, commit messages) rarely matches.
const FAILURE_SHAPES =
  /error\[E\d+\]|error: could not compile|error: aborting due to|Traceback \(most recent call last\)|^(?:=+ )?\d+ failed|^FAILED (?:\S+::|\S+\.py)|compilation terminated\.|npm ERR!|BUILD FAILED|Build FAILED|FAILED: |^make(?:\[\d+\])?: \*\*\*/m

/** Basename of the command head, skipping leading env-var assignments. */
function firstToken(command: string): string {
  for (const token of (command ?? '').trim().split(/\s+/)) {
    if (!token.includes('=') || token.startsWith('=') || token.startsWith('./') || token.startsWith('/')) {
      return token.split('/').pop() ?? ''
    }
  }
  return ''
}

/**
 * Warning note when an exit-0 result likely masks a failure (callers gate on
 * exit 0). Undefined when nothing is masked.
 */
export function annotateMaskedSuccess(
  command: string,
  output: string,
): string | undefined {
  const window = (output ?? '').slice(0, SCAN_CHARS)
  if (!command || !window) return undefined
  if (READONLY_HEADS.has(firstToken(command))) return undefined
  if (!FAILURE_SHAPES.test(window)) return undefined
  for (const [pattern, note] of MASKING_SHAPES) {
    if (pattern.test(command)) return note
  }
  return undefined
}

/**
 * One short recovery hint for a failed command, or undefined. Only the first
 * matching output pattern is used; exit-code hints come after.
 */
export function annotateFailure(
  command: string,
  exitCode: number,
  output: string,
): string | undefined {
  if (exitCode === 0) return undefined
  if (exitCode === 126) {
    const hint = wrapperCdHint(output)
    if (hint) return hint
  }
  const window = (output ?? '').slice(0, SCAN_CHARS)
  if (window) {
    for (const hint of OUTPUT_HINTS) {
      const result = hint(command ?? '', window)
      if (result) return result
    }
  }
  return EXIT_CODE_HINTS[exitCode]
}
