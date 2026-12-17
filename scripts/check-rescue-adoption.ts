#!/usr/bin/env bun
/**
 * Self-checks for rescue-transcript adoption (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-rescue-adoption.ts
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import {
  adoptRescueFile,
  adoptRescueFiles,
} from '../src/utils/rescueAdoption.js'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const sandbox = mkdtempSync(join(tmpdir(), 'fang-rescue-adoption-'))
let fileCounter = 0

function entry(uuid: string, parentUuid: string | null): string {
  return JSON.stringify({
    type: 'user',
    uuid,
    parentUuid,
    message: { role: 'user', content: uuid },
  })
}

function put(lines: string[], trailingNewline = true): string {
  const path = join(sandbox, `case${fileCounter++}.jsonl`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, lines.join('\n') + (trailingNewline ? '\n' : ''))
  return path
}

function lineCount(path: string): number {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(line => line.trim()).length
}

try {
  // -- continues the transcript: import everything, retire the donor -------
  const transcript = put([entry('u1', null), entry('u2', 'u1')])
  const rescue = put([entry('u3', 'u2'), entry('u4', 'u3')])
  const adopted = adoptRescueFile(rescue, transcript)
  check(
    'imports the donor lines',
    adopted.ok && adopted.adopted && adopted.donorRetired && adopted.imported === 2,
    JSON.stringify(adopted),
  )
  check('the transcript now has every entry', lineCount(transcript) === 4)
  check('the donor is archived, not deleted', !existsSync(rescue))
  check(
    'the archived donor is kept next to the rescue dir',
    readdirSync(sandbox).some(name => name.includes('.adopted.jsonl')),
  )

  // -- second run: the donor is gone, nothing is claimed -------------------
  const again = adoptRescueFile(rescue, transcript)
  check(
    'a retired donor is not adopted twice',
    !again.ok && !again.adopted && again.imported === 0,
  )
  check('the transcript is unchanged', lineCount(transcript) === 4)

  // -- donor predates the transcript: no append, no retire -----------------
  const forked = put([entry('u5', 'u2-another-branch')])
  const stranded = adoptRescueFile(forked, transcript)
  check(
    'a donor that does not continue the transcript is refused',
    !stranded.ok && !stranded.adopted && !stranded.donorRetired,
    JSON.stringify(stranded.errors),
  )
  check('the refused donor is left in place', existsSync(forked))
  check('the transcript is unchanged', lineCount(transcript) === 4)

  // -- already-present entries are skipped, the rest imported -------------
  const partial = put([entry('u2', 'u1'), entry('u5', 'u4')])
  const deduped = adoptRescueFile(partial, transcript)
  check(
    'already-present entries are skipped',
    deduped.adopted && deduped.skipped === 1 && deduped.imported === 1,
    JSON.stringify(deduped),
  )
  check('the new entry landed', lineCount(transcript) === 5)

  // -- missing transcript: the rescue rebuilds it --------------------------
  const rebuilt = join(sandbox, 'rebuilt', 'session.jsonl')
  const orphan = put([entry('r1', null), entry('r2', 'r1')])
  const recovered = adoptRescueFile(orphan, rebuilt)
  check(
    'a missing transcript is rebuilt from the rescue',
    recovered.adopted && recovered.donorRetired && lineCount(rebuilt) === 2,
    JSON.stringify(recovered),
  )

  // -- a partial trailing line is not glued to the next entry --------------
  const partialTail = put([entry('p1', null)], false)
  const next = put([entry('p2', 'p1')])
  adoptRescueFile(next, partialTail)
  const partialContent = readFileSync(partialTail, 'utf8')
  const partialLines = partialContent.split('\n').filter(line => line.trim())
  check(
    'a missing trailing newline is repaired before appending',
    partialLines.length === 2 &&
      partialLines.every(line => {
        try {
          JSON.parse(line)
          return true
        } catch {
          return false
        }
      }),
    `${partialLines.length} line(s)`,
  )

  // -- malformed donor lines block retirement ------------------------------
  const malformed = put([entry('m1', null), '{not json'])
  const refused = adoptRescueFile(malformed, join(sandbox, 'malformed-target.jsonl'))
  check(
    'an unparseable donor is imported but not retired',
    refused.ok && !refused.adopted && !refused.donorRetired && refused.imported === 1,
    JSON.stringify(refused),
  )
  check('the unparseable donor is left in place', existsSync(malformed))

  // -- directory scan: newest matching transcript wins, orphans kept ------
  const rescueDir = join(sandbox, 'scan', 'rescue')
  const projectsDir = join(sandbox, 'scan', 'projects')
  mkdirSync(rescueDir, { recursive: true })
  mkdirSync(join(projectsDir, 'a'), { recursive: true })
  mkdirSync(join(projectsDir, 'b'), { recursive: true })
  const sessionName = 'session-1.jsonl'
  writeFileSync(join(projectsDir, 'a', sessionName), entry('s1', null) + '\n')
  writeFileSync(
    join(projectsDir, 'b', sessionName),
    entry('s1', null) + '\n' + entry('s2', 's1') + '\n',
  )
  writeFileSync(join(rescueDir, sessionName), entry('s3', 's2') + '\n')
  writeFileSync(join(rescueDir, 'orphan.jsonl'), entry('o1', null) + '\n')

  const summary = adoptRescueFiles({ rescueDir, projectsDir })
  check(
    'the scan adopts the matching donor',
    summary.adopted === 1 && summary.imported === 1,
    JSON.stringify(summary),
  )
  check(
    'the scan keeps the donor without a transcript',
    summary.kept === 1 && existsSync(join(rescueDir, 'orphan.jsonl')),
  )
  check(
    'the scan picks the transcript the donor continues',
    lineCount(join(projectsDir, 'b', sessionName)) === 3 &&
      lineCount(join(projectsDir, 'a', sessionName)) === 1,
  )
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
