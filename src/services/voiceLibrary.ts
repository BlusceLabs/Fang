/**
 * Voice catalog search for speech output.
 *
 * Two sources share one paginated shape: the public voice library
 * (`GET /v1/shared-voices`, the default) and the account's own voices
 * (`GET /v2/voices`: premade plus saved, cloned and designed). `next_page` is
 * opaque to the model: a page number for the library and a cursor token for
 * the account.
 *
 * Fang currently has speech input only; this module is the provider-neutral
 * search logic (request building, compact rows, paging) ready for a
 * text-to-speech tool.
 */

import { z } from 'zod/v4'

export const VOICE_SOURCES = ['library', 'account'] as const
export type VoiceSource = (typeof VOICE_SOURCES)[number]

/** `GET /v1/shared-voices` sort keys; the default ranks by a year of real usage. */
export const LIBRARY_SORTS = [
  'usage_character_count_1y',
  'trending',
  'cloned_by_count',
  'created_date',
] as const
export type LibrarySort = (typeof LIBRARY_SORTS)[number]

export const DEFAULT_PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 100
const DESCRIPTION_MAX_CHARS = 240
const FILTERS = ['gender', 'age', 'accent', 'language'] as const

export const findVoicesSchema = z.object({
  query: z
    .string()
    .optional()
    .describe("Free-text search, e.g. 'orc' or 'gravelly old'."),
  source: z.enum(VOICE_SOURCES).optional(),
  gender: z.string().optional().describe('e.g. male, female, neutral.'),
  age: z.string().optional().describe('e.g. young, middle_aged, old.'),
  accent: z.string().optional().describe('e.g. british, american, scottish.'),
  language: z.string().optional().describe('ISO 639-1 code, e.g. en.'),
  use_case: z
    .string()
    .optional()
    .describe('Library only, e.g. characters_animation, narrative_story, conversational.'),
  sort: z.enum(LIBRARY_SORTS).optional(),
  page: z
    .string()
    .optional()
    .describe('next_page from the previous result.'),
  page_size: z.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
})
export type FindVoicesInput = z.infer<typeof findVoicesSchema>

export type VoiceRow = {
  voice_id?: string
  name?: string
  gender?: unknown
  age?: unknown
  accent?: unknown
  language?: unknown
  descriptive?: unknown
  use_case?: unknown
  category?: unknown
  description?: string
  credit_rate?: unknown
  preview_url?: unknown
}

/** Normalize whitespace and cap a description, ending in an ellipsis. */
export function clipVoiceDescription(value: unknown): string {
  const text = String(value ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
  return text.length <= DESCRIPTION_MAX_CHARS
    ? text
    : text.slice(0, DESCRIPTION_MAX_CHARS - 1) + '…'
}

/**
 * One compact voice. Library rows carry the traits at the top level; account
 * rows put them under `labels` (which may spell keys with spaces).
 */
export function voiceRow(voice: Record<string, unknown>): VoiceRow {
  const labels =
    typeof voice.labels === 'object' && voice.labels !== null
      ? (voice.labels as Record<string, unknown>)
      : {}
  const row: VoiceRow = { voice_id: voice.voice_id as string | undefined, name: voice.name as string | undefined }
  for (const key of ['gender', 'age', 'accent', 'language', 'descriptive', 'use_case'] as const) {
    const value = voice[key] || labels[key] || labels[key.replace('_', ' ')]
    if (value) row[key] = value
  }
  if (voice.category) row.category = voice.category
  if (voice.description) row.description = clipVoiceDescription(voice.description)
  // A library voice billed at a custom credit multiplier.
  if (voice.rate !== undefined && voice.rate !== null && voice.rate !== 1) {
    row.credit_rate = voice.rate
  }
  if (voice.preview_url) row.preview_url = voice.preview_url
  return row
}

export type VoiceSearchPage = {
  success: true
  source: VoiceSource
  count: number
  voices: VoiceRow[]
  next_page: string | null
  configured_voice_id: string | null
  total?: number
}

/**
 * Decode one response body into a compact page. `page` is the cursor that
 * produced it; `configuredVoiceId` is the account's saved default.
 */
export function voiceSearchPage(
  source: VoiceSource,
  body: Record<string, unknown>,
  page: string,
  configuredVoiceId?: string,
): VoiceSearchPage {
  const rawVoices = Array.isArray(body.voices) ? body.voices : []
  const voices = rawVoices
    .filter((voice): voice is Record<string, unknown> => typeof voice === 'object' && voice !== null)
    .map(voiceRow)
  const result: VoiceSearchPage = {
    success: true,
    source,
    count: voices.length,
    voices,
    next_page: nextVoicePage(source, body, page),
    configured_voice_id: configuredVoiceId ?? null,
  }
  if (source === 'library' && body.total_count) result.total = Number(body.total_count)
  return result
}

/** The cursor for the following page, or null when the source is done. */
export function nextVoicePage(
  source: VoiceSource,
  body: { has_more?: unknown; next_page_token?: unknown },
  page: string,
): string | null {
  if (!body.has_more) return null
  if (source === 'account') return typeof body.next_page_token === 'string' && body.next_page_token ? body.next_page_token : null
  return String(Number.parseInt(page || '0', 10) + 1)
}

export type VoiceRequest = { path: string; params: Record<string, unknown> }

/**
 * The `(path, params)` for one source. Throws on a bad library cursor or sort,
 * so the caller can surface the message instead of sending a wrong request.
 */
export function voiceSearchRequest(
  input: FindVoicesInput,
): VoiceRequest {
  const source: VoiceSource = (input.source ?? VOICE_SOURCES[0]) as VoiceSource
  if (!VOICE_SOURCES.includes(source)) {
    throw new Error(`find_voices.source must be one of ${VOICE_SOURCES.join(', ')}`)
  }
  const pageSize = clampPageSize(input.page_size)
  const params: Record<string, unknown> = { page_size: pageSize }
  for (const name of FILTERS) {
    const value = input[name]?.trim().toLowerCase()
    if (value) params[name] = value
  }
  const query = input.query?.trim()
  if (query) params.search = query
  const page = input.page?.trim() ?? ''

  if (source === 'account') {
    params.include_total_count = 'false'
    if (page) params.next_page_token = page
    return { path: '/v2/voices', params }
  }

  if (page && !/^\d+$/.test(page)) {
    throw new Error(`Invalid library page '${page}': pass next_page from the previous result.`)
  }
  const sort = input.sort?.trim().toLowerCase() ?? ''
  if (sort && !(LIBRARY_SORTS as readonly string[]).includes(sort)) {
    throw new Error(`find_voices.sort must be one of ${LIBRARY_SORTS.join(', ')}`)
  }
  params.sort = sort || LIBRARY_SORTS[0]
  const useCase = input.use_case?.trim().toLowerCase()
  if (useCase) params.use_cases = [useCase]
  params.page = Number.parseInt(page || '0', 10)
  return { path: '/v1/shared-voices', params }
}

function clampPageSize(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_PAGE_SIZE
  return Math.max(1, Math.min(MAX_PAGE_SIZE, Math.trunc(value)))
}
