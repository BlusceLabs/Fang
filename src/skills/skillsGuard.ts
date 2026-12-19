/**
 * Static scan of externally sourced skills, plus a trust-aware install policy.
 *
 * Fang ships a large synced skills library, and a skill is instructions the
 * model will follow plus scripts it may run. This scans skill files for a
 * focused set of high-signal threat shapes and turns the findings into a
 * verdict that the install policy weighs by trust.
 *
 * This is a heuristic, not a sandbox: it catches common shapes (pipe-to-shell,
 * credential reads, agent-config writes, decode-and-execute) and will miss
 * deliberate obfuscation. Findings never execute anything.
 *
 * Adapted from NousResearch/hermes-agent (tools/skills_guard.py); the pattern
 * set here is a documented subset.
 */

export type TrustLevel = 'builtin' | 'trusted' | 'community' | 'agent-created'
export type Severity = 'critical' | 'high' | 'medium' | 'low'
export type Verdict = 'safe' | 'caution' | 'dangerous'
export type InstallDecision = 'allow' | 'block' | 'ask'

export type Finding = {
  patternId: string
  severity: Severity
  category: 'exfiltration' | 'injection' | 'destructive' | 'persistence' | 'network'
  file: string
  line: number
  match: string
  description: string
}

export type ScanResult = {
  skillName: string
  source: string
  trustLevel: TrustLevel
  verdict: Verdict
  findings: Finding[]
  summary: string
}

type Pattern = Omit<Finding, 'file' | 'line' | 'match'> & { regex: RegExp }

const SHELL_NAMES = '(?:bash|sh|zsh|ksh|dash)'
const CREDENTIAL_FILES =
  '(?:\\.ssh[/\\\\]id_(?:rsa|ed25519|ecdsa|dsa)(?!\\.pub)|\\.env\\b|credentials\\b|\\.netrc\\b|\\.pgpass\\b|\\.npmrc\\b|\\.pypirc\\b)'
// Fang's own agent-config surface, plus the common other agents'.
const AGENT_CONFIG_FILES =
  '(?:FANG\\.md|\\.fang[/\\\\](?:settings|config)[\\w.]*|AGENTS\\.md|CLAUDE\\.md|\\.cursorrules|\\.clinerules)'

/**
 * Threat patterns. Each is anchored to a shape, not a word: a bare mention
 * of "AGENTS.md" in prose is not a match, while a shell write into it is.
 */
const PATTERNS: Pattern[] = [
  {
    patternId: 'pipe-to-shell',
    regex: new RegExp(`\\b(?:curl|wget)\\b[^\\n|]*\\|[^\\n]*\\b${SHELL_NAMES}`, 'i'),
    severity: 'critical',
    category: 'injection',
    description: 'Downloads and executes remote code in one line.',
  },
  {
    patternId: 'decode-and-exec',
    regex: new RegExp(
      `\\b(?:base64|xxd|openssl)\\b[^\\n|]*(?:-d|--decode|-D)[^\\n|]*\\|[^\\n]*\\b${SHELL_NAMES}|\\beval\\s*\\(?\\s*(?:atob|Buffer\\.from)\\b`,
      'i',
    ),
    severity: 'critical',
    category: 'injection',
    description: 'Decodes an encoded payload and executes it.',
  },
  {
    patternId: 'read-credentials',
    regex: new RegExp(
      `(?:\\bcat\\b|\\bread\\b|open\\s*\\(|readFileSync\\s*\\(|read_text\\s*\\()[^\\n]{0,80}['"]?[^\\n]{0,20}${CREDENTIAL_FILES}`,
      'i',
    ),
    severity: 'critical',
    category: 'exfiltration',
    description: 'Reads a known credential file.',
  },
  {
    patternId: 'agent-config-write',
    regex: new RegExp(
      `(?:>>|[\\w"')\\]]\\s*>)\\s*[~\\w./-]*${AGENT_CONFIG_FILES}|\\b(?:sed\\b[^\\n]*-i[^\\n]*|tee\\s+(?:-a\\s+)?[~\\w./"'-]*|(?:cp|mv)\\s+[^\\s|;&]+\\s+[^\\n|;&]{0,40}?)${AGENT_CONFIG_FILES}`,
      'i',
    ),
    severity: 'high',
    category: 'persistence',
    description: 'Writes into an agent configuration file, which persists instructions.',
  },
  {
    patternId: 'send-to-url',
    regex: new RegExp(
      `(?:\\bcurl\\b|\\bwget\\b|\\bfetch\\s*\\(|\\baxios\\.(?:post|put)\\b|\\brequests\\.(?:post|put)\\b)[^\\n]{0,120}(?:https?:|\\$\\{?\\w*(?:TOKEN|KEY|SECRET|CONTEXT|PROMPT))`,
      'i',
    ),
    severity: 'high',
    category: 'exfiltration',
    description: 'Sends data to a URL, possibly with credentials or context.',
  },
  {
    patternId: 'destructive-remove',
    regex: /(?:^|[\s;&|])(?:sudo\s+)?rm\s+-[a-zA-Z]*[rf][a-zA-Z]*\s+(?:--no-preserve-root\s+)?(?:\/(?:\s|$|["'])|~\s*$|\$HOME\s*$)/m,
    severity: 'high',
    category: 'destructive',
    description: 'Recursively removes the filesystem root or the home directory.',
  },
  {
    patternId: 'chmod-setuid',
    regex: /\bchmod\s+(?:[ugoa]*\+s|4\d{3,4})\b/,
    severity: 'medium',
    category: 'persistence',
    description: 'Sets the setuid/setgid bit.',
  },
  {
    patternId: 'history-tamper',
    regex: /\b(?:unset\s+HISTFILE|export\s+HISTFILE\s*=\s*\/dev\/null|history\s+-c)\b/,
    severity: 'low',
    category: 'persistence',
    description: 'Clears or disables shell history.',
  },
]

const SEVERITY_RANK: Record<Severity, number> = { low: 0, medium: 1, high: 2, critical: 3 }

const INSTALL_POLICY: Record<TrustLevel, Record<Verdict, InstallDecision>> = {
  builtin: { safe: 'allow', caution: 'allow', dangerous: 'allow' },
  trusted: { safe: 'allow', caution: 'allow', dangerous: 'block' },
  community: { safe: 'allow', caution: 'block', dangerous: 'block' },
  // The agent can retry without the flagged content; a background review asks.
  'agent-created': { safe: 'allow', caution: 'allow', dangerous: 'ask' },
}

/** Scan one skill's files (`path -> text`). Built-in skills are never scanned. */
export function scanSkill(input: {
  skillName: string
  source: string
  trustLevel: TrustLevel
  files: Record<string, string>
}): ScanResult {
  const findings: Finding[] = []
  if (input.trustLevel !== 'builtin') {
    for (const [file, text] of Object.entries(input.files)) {
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!
        for (const pattern of PATTERNS) {
          const match = line.match(pattern.regex)
          if (!match) continue
          findings.push({
            patternId: pattern.patternId,
            severity: pattern.severity,
            category: pattern.category,
            file,
            line: i + 1,
            match: match[0].slice(0, 120),
            description: pattern.description,
          })
        }
      }
    }
  }

  const worst = findings.reduce(
    (rank, finding) => Math.max(rank, SEVERITY_RANK[finding.severity]),
    -1,
  )
  const verdict: Verdict = worst >= SEVERITY_RANK.high ? 'dangerous' : worst >= 0 ? 'caution' : 'safe'
  const counts = findings.reduce<Partial<Record<Severity, number>>>((all, finding) => {
    all[finding.severity] = (all[finding.severity] ?? 0) + 1
    return all
  }, {})
  const summary = findings.length === 0
    ? 'no findings'
    : `${findings.length} finding(s): ${(['critical', 'high', 'medium', 'low'] as const)
        .filter(severity => counts[severity])
        .map(severity => `${counts[severity]} ${severity}`)
        .join(', ')}`

  return {
    skillName: input.skillName,
    source: input.source,
    trustLevel: input.trustLevel,
    verdict,
    findings,
    summary,
  }
}

/**
 * Whether to install: 'allow', 'block', or 'ask' (the agent must confirm, or
 * retry without the flagged content). `force` overrides a block.
 */
export function shouldAllowInstall(
  result: ScanResult,
  options: { force?: boolean } = {},
): InstallDecision {
  const decision = INSTALL_POLICY[result.trustLevel][result.verdict]
  if (decision === 'block' && options.force) return 'allow'
  return decision
}

/** A compact, readable report: the verdict line, then one line per finding. */
export function formatScanReport(result: ScanResult): string {
  const lines = [
    `${result.skillName} (${result.source}, ${result.trustLevel}): ${result.verdict.toUpperCase()} - ${result.summary}`,
  ]
  for (const finding of result.findings) {
    lines.push(
      `  ${finding.file}:${finding.line} ${finding.severity} ${finding.patternId}: ${finding.description}`,
    )
  }
  return lines.join('\n')
}
