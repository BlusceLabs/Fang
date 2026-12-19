#!/usr/bin/env bun
/**
 * Self-checks for skill-view dedup (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-skill-view-dedup.ts
 */
import {
  createSkillViewDedup,
  resetSharedSkillViewDedup,
  sharedSkillViewDedup,
  SKILL_VIEW_DEDUP_MESSAGE,
} from '../src/skills/skillViewDedup.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const content = '# Skill\n## When to Use\nAlways.'
const base = { sessionId: 'session-1', name: 'review', filePath: 'SKILL.md', result: content }

// --- first view, then an identical repeat ------------------------------------
{
  const dedup = createSkillViewDedup()
  check('the first view is served in full', dedup.dedup(base) === undefined)
  const stub = dedup.dedup(base)
  check('an identical repeat returns a stub', stub !== undefined)
  const parsed = JSON.parse(stub!) as Record<string, unknown>
  check('the stub says unchanged', parsed.status === 'unchanged' && parsed.dedup === true && parsed.content_returned === false)
  check('the stub names the skill and file', parsed.name === 'review' && parsed.file === 'SKILL.md')
  check('the stub explains itself', parsed.message === SKILL_VIEW_DEDUP_MESSAGE)
}

// --- changed content is served again -------------------------------------------
{
  const dedup = createSkillViewDedup()
  dedup.dedup(base)
  check('changed content is served in full', dedup.dedup({ ...base, result: content + '\nmore' }) === undefined)
  check('the changed content replaces the digest', dedup.dedup({ ...base, result: content + '\nmore' }) !== undefined)
}

// --- setup-needed views are never deduplicated ---------------------------------
{
  const dedup = createSkillViewDedup()
  dedup.dedup(base)
  check('a setup-needed view is served in full', dedup.dedup({ ...base, setupNeeded: true }) === undefined)
  check('a not-ready view is served in full', dedup.dedup({ ...base, readinessStatus: 'setup_needed' }) === undefined)
}

// --- identity is name plus file -------------------------------------------------
{
  const dedup = createSkillViewDedup()
  dedup.dedup(base)
  check('another file is a separate entry', dedup.dedup({ ...base, filePath: 'references/x.md' }) === undefined)
  check('another skill is a separate entry', dedup.dedup({ ...base, name: 'other' }) === undefined)
  check('the original is still deduplicated', dedup.dedup(base) !== undefined)
}

// --- the capacity bound -----------------------------------------------------------
{
  const dedup = createSkillViewDedup({ cap: 2 })
  dedup.dedup({ ...base, name: 'a' })
  dedup.dedup({ ...base, name: 'b' })
  dedup.dedup({ ...base, name: 'c' })
  check('the oldest entry is evicted', dedup.dedup({ ...base, name: 'a' }) === undefined)
  check('the newest entry is kept', dedup.dedup({ ...base, name: 'c' }) !== undefined)
}

// --- release ---------------------------------------------------------------------------
{
  const dedup = createSkillViewDedup()
  dedup.dedup({ ...base, toolCallId: 'call-1' })
  dedup.release({ sessionId: 'session-1', toolCallId: 'call-1', delivered: content })
  check('a whole delivered result keeps the entry', dedup.dedup(base) !== undefined)
}
{
  const dedup = createSkillViewDedup()
  dedup.dedup({ ...base, toolCallId: 'call-2' })
  dedup.release({ sessionId: 'session-1', toolCallId: 'call-2', delivered: 'a spill preview' })
  check('a replaced result releases the entry', dedup.dedup(base) === undefined)
}
{
  const dedup = createSkillViewDedup()
  dedup.dedup({ ...base, toolCallId: 'call-3' })
  dedup.release({ sessionId: 'session-1', toolCallId: 'call-3', delivered: content + '\n\n[notice appended]' })
  check('an appended notice keeps the entry', dedup.dedup(base) !== undefined)
}
{
  const dedup = createSkillViewDedup()
  dedup.dedup({ ...base, toolCallId: 'call-4' })
  dedup.release({ sessionId: 'other-session', toolCallId: 'call-4', delivered: 'x' })
  check('release is per session', dedup.dedup(base) !== undefined)
}

// --- reset --------------------------------------------------------------------------------
{
  const dedup = createSkillViewDedup()
  dedup.dedup(base)
  dedup.dedup({ ...base, sessionId: 'session-2' })
  dedup.reset('session-1')
  check('one session resets', dedup.dedup(base) === undefined)
  check('another session keeps its entries', dedup.dedup({ ...base, sessionId: 'session-2' }) !== undefined)
  dedup.reset()
  check('reset clears every session', dedup.dedup({ ...base, sessionId: 'session-2' }) === undefined)
}

// --- the shared registry used by the skill paths ---------------------------
{
  const shared = sharedSkillViewDedup()
  check('the shared registry is one instance', sharedSkillViewDedup() === shared)
  const entry = { sessionId: 'shared-session', name: 'review', result: 'content' }
  shared.dedup(entry)
  check('the shared registry deduplicates', shared.dedup(entry) !== undefined)
  resetSharedSkillViewDedup()
  check('the shared registry resets after compaction', shared.dedup(entry) === undefined)
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
