/**
 * Checks for the evidence & citations engine. Pure heuristics plus one live
 * VerifyClaims call against example.com:
 *
 *   bun scripts/check-evidence.ts
 */
import type { ToolUseContext } from '../src/Tool.js'
import {
  canonicalizeUrl,
  classifySource,
  createEvidenceSource,
  extractNumbers,
  splitIntoPassages,
  tokenizeClaim,
  verifyClaim,
} from '../src/services/evidence/index.js'
import type {
  EvidencePassage,
  EvidenceSource,
} from '../src/services/evidence/types.js'
import { VerifyClaimsTool } from '../src/tools/VerifyClaimsTool/VerifyClaimsTool.js'

Object.assign(globalThis, { MACRO: { VERSION: 'test' } })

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

// ── Source classification ──────────────────────────────────────────
check(
  'classifies .gov as primary',
  classifySource('https://www.nasa.gov/report').sourceType === 'primary',
)
check(
  'classifies wikipedia as tertiary',
  classifySource('https://en.wikipedia.org/wiki/TypeScript').sourceType ===
    'tertiary',
)
check(
  'classifies reddit as user-generated',
  classifySource('https://www.reddit.com/r/foo').sourceType === 'user-generated',
)
check(
  'classifies a news outlet as secondary',
  classifySource('https://www.reuters.com/tech').sourceType === 'secondary',
)
check(
  'classifies an unknown domain as unknown',
  classifySource('https://some-random-site.dev/post').sourceType === 'unknown',
)

// ── URL canonicalization ───────────────────────────────────────────
check(
  'canonicalizeUrl strips fragment, default port and trailing slash',
  canonicalizeUrl('HTTPS://Example.COM:443/Path/?q=1#frag') ===
    'https://example.com/Path?q=1',
  canonicalizeUrl('HTTPS://Example.COM:443/Path/?q=1#frag'),
)

// ── Passages ───────────────────────────────────────────────────────
const longParagraph = 'A'.repeat(1300)
const content = [
  'Short note.',
  'This paragraph is long enough to become its own passage and it talks about TypeScript.',
  longParagraph,
].join('\n\n')
const passages = splitIntoPassages('src_001', content)
check(
  'splitIntoPassages skips tiny fragments and splits oversized blocks',
  passages.length >= 2 &&
    passages.every(p => p.text.length >= 40) &&
    passages.every(
      (p, i) => p.id === `src_001:p${i}` && p.sourceId === 'src_001',
    ),
  passages.map(p => `${p.id}:${p.text.length}`).join(' '),
)
check(
  'splitIntoPassages offsets point back into the source',
  passages.every(
    p => content.slice(p.start, p.end).includes(p.text.slice(0, 20)),
  ),
)

// ── Claim tokenization ────────────────────────────────────────────
check(
  'tokenizeClaim drops stopwords and keeps numbers',
  JSON.stringify(tokenizeClaim('The library was released in 2026 with 3 tools')) ===
    JSON.stringify(['library', 'released', '2026', '3', 'tools']),
  tokenizeClaim('The library was released in 2026 with 3 tools').join(','),
)
check(
  'extractNumbers normalizes separators',
  JSON.stringify(extractNumbers('1,000 users and 2.5% growth')) ===
    JSON.stringify(['1000', '2.5']),
  extractNumbers('1,000 users and 2.5% growth').join(','),
)

// ── Verdicts ──────────────────────────────────────────────────────
const source: EvidenceSource = createEvidenceSource({
  id: 'src_001',
  url: 'https://example.com/doc',
  content: 'unused',
})
const sourcesById = new Map([['src_001', source]])
const passage = (id: string, text: string): EvidencePassage => ({
  id,
  sourceId: 'src_001',
  text,
  start: 0,
  end: text.length,
})

const supported = verifyClaim(
  'TypeScript is developed by Microsoft',
  [passage('p1', 'TypeScript is a language developed by Microsoft.')],
  sourcesById,
)
check(
  'supported when the passage covers the claim',
  supported.status === 'supported' && supported.citations.length === 1,
  `${supported.status} ${supported.confidence}`,
)

const unverified = verifyClaim(
  'Sourdough needs a starter',
  [passage('p1', 'TypeScript is a language developed by Microsoft.')],
  sourcesById,
)
check(
  'unverified when nothing overlaps',
  unverified.status === 'unverified' && unverified.citations.length === 0,
  `${unverified.status} ${unverified.confidence}`,
)

const partial = verifyClaim(
  'TypeScript 7 was released in 2026',
  [passage('p1', 'TypeScript 7 was released.')],
  sourcesById,
)
check(
  'partially-supported when a number is missing',
  partial.status === 'partially-supported',
  `${partial.status} ${partial.confidence}`,
)

const contradicted = verifyClaim(
  'Bun does not support Windows',
  [passage('p1', 'Bun supports Windows well.')],
  sourcesById,
)
check(
  'contradicted on negation mismatch',
  contradicted.status === 'contradicted',
  `${contradicted.status} ${contradicted.confidence}`,
)

const conflicting = verifyClaim(
  'The cache is enabled by default',
  [
    passage('p1', 'The cache is enabled by default for all requests.'),
    passage('p2', 'The cache is not enabled by default for all requests.'),
  ],
  sourcesById,
)
check(
  'conflicting when strong passages disagree',
  conflicting.status === 'conflicting',
  `${conflicting.status} ${conflicting.confidence}`,
)

// ── Live tool call ───────────────────────────────────────────────
const context = {
  abortController: new AbortController(),
} as unknown as ToolUseContext
const result = await VerifyClaimsTool.call(
  {
    claims: ['Example Domain is for documentation examples'],
    urls: ['https://example.com'],
  },
  context,
  async () => ({ behavior: 'allow', updatedInput: {} }) as never,
  undefined as never,
)
check(
  'VerifyClaims fetches a source and cites it',
  result.data.sources.length === 1 &&
    result.data.claims[0]?.status !== 'unverified' &&
    (result.data.claims[0]?.citations.length ?? 0) > 0,
  `${result.data.sources.length} source(s), ${result.data.claims[0]?.status} ${
    result.data.claims[0]?.confidence
  }`,
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
