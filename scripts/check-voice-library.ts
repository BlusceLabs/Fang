#!/usr/bin/env bun
/**
 * Self-checks for voice catalog search (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-voice-library.ts
 */
import {
  clipVoiceDescription,
  findVoicesSchema,
  nextVoicePage,
  voiceRow,
  voiceSearchPage,
  voiceSearchRequest,
} from '../src/services/voiceLibrary.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

function throws(fn: () => unknown): string | undefined {
  try {
    fn()
    return undefined
  } catch (error) {
    return (error as Error).message
  }
}

// --- request building -------------------------------------------------------
const library = voiceSearchRequest({ query: 'orc', gender: 'Male' })
check('the library is the default source', library.path === '/v1/shared-voices')
check('the default sort ranks by a year of usage', library.params.sort === 'usage_character_count_1y')
check('filters are lowercased', library.params.gender === 'male')
check('the query becomes search', library.params.search === 'orc')
check('the default page is 0', library.params.page === 0)
check('the default page size is 20', library.params.page_size === 20)

const sized = voiceSearchRequest({ page_size: 500, page: '2', use_case: 'Characters_Animation' })
check('page size is capped at 100', sized.params.page_size === 100)
check('the library cursor is a page number', sized.params.page === 2)
check('use_case maps to use_cases', JSON.stringify(sized.params.use_cases) === JSON.stringify(['characters_animation']))

const account = voiceSearchRequest({ source: 'account', page: 'tok-1' })
check('the account source uses /v2/voices', account.path === '/v2/voices')
check('the account cursor is a token', account.params.next_page_token === 'tok-1')
check('the account source asks for no total count', account.params.include_total_count === 'false')
check('the account source sends no library sort', account.params.sort === undefined)

check(
  'a non-numeric library cursor is rejected',
  throws(() => voiceSearchRequest({ page: 'tok-1' }))?.includes('Invalid library page') === true,
)
check(
  'an unknown sort is rejected',
  throws(() => voiceSearchRequest({ sort: 'nope' as never }))?.includes('find_voices.sort') === true,
)
check(
  'an invalid page size falls back to the default',
  voiceSearchRequest({ page_size: Number.NaN }).params.page_size === 20,
)

// --- schema -------------------------------------------------------------------
check('the schema accepts a full input', findVoicesSchema.safeParse({ query: 'orc', source: 'library', sort: 'trending', page_size: 50 }).success)
check('the schema rejects an unknown source', !findVoicesSchema.safeParse({ source: 'elsewhere' }).success)
check('the schema rejects an oversized page', !findVoicesSchema.safeParse({ page_size: 101 }).success)
check('the schema accepts an empty input', findVoicesSchema.safeParse({}).success)

// --- rows ---------------------------------------------------------------------
const libraryRow = voiceRow({
  voice_id: 'v1',
  name: 'Orc Chief',
  gender: 'male',
  age: 'old',
  description: 'A   gravelly\nwar chief.',
  rate: 2,
  preview_url: 'https://example.com/v1.mp3',
})
check('a library row keeps top-level traits', libraryRow.gender === 'male' && libraryRow.age === 'old')
check('a description is normalized and kept', libraryRow.description === 'A gravelly war chief.')
check('a custom credit rate is kept', libraryRow.credit_rate === 2)
check('a preview URL is kept', libraryRow.preview_url === 'https://example.com/v1.mp3')

const accountRow = voiceRow({
  voice_id: 'v2',
  name: 'Mine',
  labels: { gender: 'female', use_case: 'narrative_story', 'use case': 'ignored' },
  rate: 1,
})
check('an account row reads labels', accountRow.gender === 'female' && accountRow.use_case === 'narrative_story')
check('a standard rate is omitted', accountRow.credit_rate === undefined)
check('a label spelled with a space is a fallback', voiceRow({ labels: { 'use case': 'x' } }).use_case === 'x')

const longDescription = 'w'.repeat(500)
check('a long description is clipped to 240 with an ellipsis', clipVoiceDescription(longDescription).length === 240 && clipVoiceDescription(longDescription).endsWith('…'))

// --- paging -------------------------------------------------------------------
check('the library advances by page number', nextVoicePage('library', { has_more: true }, '2') === '3')
check('the library starts at page 1', nextVoicePage('library', { has_more: true }, '') === '1')
check('the account returns its token', nextVoicePage('account', { has_more: true, next_page_token: 'tok-2' }, '') === 'tok-2')
check('the account without a token ends', nextVoicePage('account', { has_more: true }, '') === null)
check('the last page has no next', nextVoicePage('library', { has_more: false }, '2') === null)

// --- page decoding ------------------------------------------------------------
const page = voiceSearchPage(
  'library',
  { voices: [{ voice_id: 'v1', name: 'A' }, 'junk', { voice_id: 'v2', name: 'B' }], has_more: true, total_count: 4021 },
  '1',
  'v2',
)
check('non-object entries are skipped', page.count === 2)
check('the library reports a total', page.total === 4021)
check('the configured voice is reported', page.configured_voice_id === 'v2')
check('the next page follows', page.next_page === '2')
const accountPage = voiceSearchPage('account', { voices: [], has_more: false }, '')
check('the account reports no total', accountPage.total === undefined)
check('an empty page still succeeds', accountPage.success && accountPage.count === 0 && accountPage.next_page === null)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
