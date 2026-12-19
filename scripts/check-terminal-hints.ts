#!/usr/bin/env bun
/**
 * Self-checks for terminal failure hints (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-terminal-hints.ts
 */
import { annotateFailure, annotateMaskedSuccess } from '../src/tools/terminalHints.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- only on failure ---------------------------------------------------------
check('a successful command has no hint', annotateFailure('ls', 0, 'error: whatever') === undefined)

// --- output patterns ---------------------------------------------------------
const notFound = annotateFailure('python script.py', 127, 'bash: line 1: python: command not found')
check('a bare python hint names python3', notFound?.includes('python3') === true, notFound)
const pip = annotateFailure('pip install x', 127, 'bash: pip: command not found')
check('a bare pip hint names the venv pip', pip?.includes('python3 -m pip') === true, pip)
const missing = annotateFailure('foo --bar', 127, 'sh: 1: foo: command not found')
check('an unknown command hint says to check PATH', missing?.includes('not installed or not on PATH') === true, missing)

const module = annotateFailure('python x.py', 1, "ModuleNotFoundError: No module named 'requests'")
check('a missing module hint points at the venv first', module?.includes('activate the project venv') === true && module?.includes("'requests'") === true, module)

const conflict = annotateFailure('git pull', 1, 'CONFLICT (content): Merge conflict in a.ts\nAutomatic merge failed; fix conflicts and then commit the result.')
check('a merge conflict hint says not to retry', conflict?.startsWith('Git merge conflict. Do not retry') === true, conflict)

const gh = annotateFailure('gh pr view --json nope', 1, 'Unknown JSON field: nope')
check('a gh field hint uses the printed list', gh?.includes("'nope'") === true, gh)

const denied = annotateFailure('cat /root/x', 1, 'cat: /root/x: Permission denied')
check('a permission hint suggests checking ownership', denied?.includes('ls -la') === true, denied)

// --- exit-code hints ----------------------------------------------------------
const timeout = annotateFailure('sleep 999', 124, '')
check('a timeout hint explains exit 124', timeout?.includes('timeout') === true, timeout)
const plain126 = annotateFailure('./script.sh', 126, '')
check('a bare 126 hint explains chmod', plain126?.includes('chmod +x') === true, plain126)

const wrapperCd = annotateFailure(
  'ls',
  126,
  'C:\\Fang: line 2: cd: /missing/dir: No such file or directory',
)
check(
  'a wrapper cd error names the directory instead',
  wrapperCd?.includes('/missing/dir') === true && wrapperCd?.includes('never ran') === true,
  wrapperCd,
)

const unknown = annotateFailure('x', 3, 'something odd')
check('an unmatched failure has no hint', unknown === undefined)

// --- scan window ---------------------------------------------------------------
const lateError = 'ok\n'.repeat(3000) + 'bash: nope: command not found'
check('only the first 4000 characters are scanned', annotateFailure('nope', 127, lateError) === undefined)

// --- masked success -------------------------------------------------------------
const masked = annotateMaskedSuccess('cargo build 2>&1 | tail -20', 'error: could not compile `foo`')
check('a piped build failure is flagged', masked?.includes('FAILED until proven otherwise') === true, masked)

const maskedFallback = annotateMaskedSuccess('cargo build || echo FAILED', 'error: could not compile `foo`')
check('an echo fallback is flagged', maskedFallback?.includes('`||` fallback') === true, maskedFallback)

check(
  'a read-only head is never flagged',
  annotateMaskedSuccess('grep -n "error: could not compile" build.log | head', 'error: could not compile') === undefined,
)
check(
  'a clean piped build is not flagged',
  annotateMaskedSuccess('cargo build | tail -5', 'Compiling foo\nFinished dev profile') === undefined,
)
check('an unpiped command is not flagged', annotateMaskedSuccess('cargo build', 'error: could not compile') === undefined)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
