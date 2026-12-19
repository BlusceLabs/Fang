/**
 * Advisory linter for SKILL.md files.
 *
 * The loader already enforces the non-negotiables; this encodes the authoring
 * conventions a human reviewer would otherwise catch. Findings never block by
 * themselves - the caller decides. Adapted from NousResearch/hermes-agent
 * (tools/skill_linter.py) to Fang's skill format and tool names.
 */

import { parseFrontmatter } from '../utils/frontmatterParser.js'

export type LintSeverity = 'error' | 'warning'

export type LintFinding = {
  severity: LintSeverity
  rule: string
  message: string
}

export type LintSkillInput = {
  /** Raw SKILL.md text. */
  markdown: string
  /** The skill's directory name, when it has one. */
  directoryName?: string
  /** Names of files in the skill directory, relative and slash-separated. */
  files?: readonly string[]
  /** How many description characters the skill index shows. */
  descriptionLimit?: number
  /** Body size budget in characters. */
  bodyBudgetChars?: number
}

/** What the skill index shows of a description. */
export const DEFAULT_DESCRIPTION_LIMIT = 60
/**
 * SKILL.md is loaded whole and rides in context for every later call, so the
 * body is a per-turn cost. The authoring standard is ~200 lines; this is ~3x.
 */
export const DEFAULT_BODY_BUDGET_CHARS = 24_000

// Shell utilities already wrapped as native tools; naming them in prose steers
// the model to a raw shell call. Banned token -> native tool to name instead.
const SHELL_UTIL_TO_TOOL: Record<string, string> = {
  grep: 'Grep',
  rg: 'Grep',
  cat: 'Read',
  head: 'Read',
  tail: 'Read',
  sed: 'Edit',
  awk: 'Edit',
  find: 'Glob',
  ls: 'Glob',
}

const MARKETING_WORDS = [
  'powerful',
  'comprehensive',
  'seamless',
  'advanced',
  'cutting-edge',
  'state-of-the-art',
  'revolutionary',
  'robust',
]

const NAME_FORMAT = /^[a-z0-9][a-z0-9_-]*$/
const WHEN_TO_USE = /^#+\s+when to use/im
const CODE_FENCE = /```[\s\S]*?```/g
const SKILL_OWNED_REF = /(references|templates|assets)\/[\w./-]+/g
const FORBIDDEN_FILES = [
  'README.md',
  'CHANGELOG.md',
  'install.sh',
  '.env',
  '.env.example',
  '.gitignore',
]

const err = (rule: string, message: string): LintFinding => ({ severity: 'error', rule, message })
const warn = (rule: string, message: string): LintFinding => ({ severity: 'warning', rule, message })

/** Lint one SKILL.md; returns every finding, in a stable order. */
export function lintSkill(input: LintSkillInput): LintFinding[] {
  const findings: LintFinding[] = []
  const { frontmatter, content } = parseFrontmatter(input.markdown)
  const name = String(frontmatter.name ?? '').trim()
  const description = String(frontmatter.description ?? '').trim().replace(/^['"]|['"]$/g, '')

  if (name && !NAME_FORMAT.test(name)) {
    findings.push(
      err(
        'name-format',
        `name '${name}' must be lowercase letters, digits, hyphens and underscores only.`,
      ),
    )
  }
  if (input.directoryName && name && name !== input.directoryName) {
    findings.push(
      err(
        'name-dir-mismatch',
        `frontmatter name '${name}' does not match directory '${input.directoryName}'; they must be identical.`,
      ),
    )
  }

  // Measure the raw authored value: the loader already truncates what the
  // index shows, so a clipped description can never be detected afterwards.
  const limit = input.descriptionLimit ?? DEFAULT_DESCRIPTION_LIMIT
  if (description.length > limit) {
    findings.push(
      warn(
        'description-length',
        `description is ${description.length} chars; the skill index shows ${limit} and clips the rest, losing routing signal. Keep it to one sentence.`,
      ),
    )
  }
  const marketing = MARKETING_WORDS.filter(word =>
    new RegExp(`\\b${word}\\b`, 'i').test(description),
  )
  if (marketing.length > 0) {
    findings.push(
      warn(
        'description-marketing',
        `description contains marketing words ${JSON.stringify(marketing)}; state the capability, not adjectives.`,
      ),
    )
  }

  const body = content ?? ''
  if (body.length > (input.bodyBudgetChars ?? DEFAULT_BODY_BUDGET_CHARS)) {
    findings.push(
      warn(
        'oversized-body',
        `SKILL.md body is ${body.length.toLocaleString()} chars (~${Math.round(body.length / 4).toLocaleString()} tokens); it stays in context for every later call. Keep always-on rules here and move topic depth into references/<topic>.md.`,
      ),
    )
  }
  if (!WHEN_TO_USE.test(body)) {
    findings.push(
      warn(
        'missing-section',
        "no 'When to Use' section found; skills need explicit trigger conditions near the top.",
      ),
    )
  }

  const prose = body.replace(CODE_FENCE, '')
  for (const [utility, tool] of Object.entries(SHELL_UTIL_TO_TOOL)) {
    if (new RegExp('`' + utility + '`').test(prose)) {
      findings.push(
        warn(
          'shell-utility-reference',
          `prose references \`${utility}\`; name the native tool \`${tool}\` instead.`,
        ),
      )
    }
  }

  if (input.files) {
    const files = new Set(input.files)
    const seen = new Set<string>()
    for (const match of prose.matchAll(SKILL_OWNED_REF)) {
      // Sentence punctuation right after a path is not part of it.
      const ref = match[0].replace(/[.,;:!?]+$/, '')
      // Duplicates, placeholders and globs are not links.
      if (seen.has(ref) || ref.includes('*') || ref.endsWith('/')) continue
      seen.add(ref)
      if (!files.has(ref)) {
        findings.push(
          warn(
            'dangling-reference',
            `body references '${ref}' but that file does not exist in the skill directory.`,
          ),
        )
      }
    }
    for (const forbidden of FORBIDDEN_FILES) {
      if (files.has(forbidden)) {
        findings.push(
          warn(
            'forbidden-file',
            `skill ships '${forbidden}'; scaffolding noise is not skill content.`,
          ),
        )
      }
    }
  }

  return findings
}

/** True when any finding is an error rather than a warning. */
export function hasErrors(findings: readonly LintFinding[]): boolean {
  return findings.some(finding => finding.severity === 'error')
}

/** One line per finding, for a CLI or log. */
export function formatFinding(finding: LintFinding): string {
  return `${finding.severity}: ${finding.rule}: ${finding.message}`
}
