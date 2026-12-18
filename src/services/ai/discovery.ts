/**
 * Gateway model discovery.
 *
 * A custom provider may declare how to read its model list instead of listing
 * every model by hand:
 *
 *   "discovery": { "format": "openai" }
 *
 * Discovery authenticates exactly as chat does (the caller supplies the
 * fetch), and everything it reads is optional metadata: a field the gateway
 * doesn't send stays unknown rather than becoming false. The OpenAI format
 * reads IDs only; the OpenRouter and LiteLLM shapes also carry limits,
 * modalities and prices.
 */

export type DiscoveryFormat = 'openai' | 'openrouter' | 'litellm'

export type DiscoveryConfig = {
  /** Required: what the gateway is expected to answer. */
  format: DiscoveryFormat
  /**
   * URL path on the base URL's host, not appended to its path. Defaults to a
   * path next to the base URL:
   * - openai / openrouter: `<base path>/models`
   * - litellm: `<base path without /v1>/v1/model/info`
   */
  path?: string
}

export type DiscoveredModel = {
  /** The gateway's own model ID; requests use this, not a catalog ID. */
  id: string
  name?: string
  contextLimit?: number
  maxInputTokens?: number
  maxOutputTokens?: number
  /** Modalities the model accepts, e.g. text, image, pdf. */
  input?: string[]
  output?: string[]
  reasoning?: boolean
  toolCall?: boolean
  /** USD per million tokens. */
  pricing?: { input?: number; output?: number }
  /** The gateway's own mode, e.g. "chat" or "embedding". */
  mode?: string
}

export type DiscoveryPage = {
  models: DiscoveredModel[]
  /** Cursor for the next page, when the format pages. */
  next?: string
}

/**
 * The list URL for a provider. Returns undefined when the base URL is not a
 * URL or the format has no path. Discovery never leaves the base URL's host.
 */
export function discoveryUrl(
  baseURL: string,
  config: DiscoveryConfig,
): string | undefined {
  let url: URL
  try {
    url = new URL(baseURL)
  } catch {
    return undefined
  }
  if (config.path !== undefined) {
    return config.path.startsWith('/')
      ? new URL(config.path, url.origin).toString()
      : undefined
  }
  const basePath = url.pathname.replace(/\/+$/, '')
  switch (config.format) {
    case 'openai':
    case 'openrouter':
      return new URL(`${basePath}/models`, url.origin).toString()
    case 'litellm':
      return new URL(
        `${basePath.replace(/\/v1$/, '')}/v1/model/info`,
        url.origin,
      ).toString()
  }
}

/**
 * Read one response page. A body that isn't a list fails the load; entries
 * without a non-empty string id are skipped and duplicates collapse.
 */
export function decodeDiscoveryPage(
  format: DiscoveryFormat,
  body: unknown,
): DiscoveryPage {
  const record = asRecord(body)
  const items = record?.data
  if (!record || !Array.isArray(items)) {
    throw new Error('model discovery: response is not a model list')
  }

  const models = new Map<string, DiscoveredModel>()
  for (const item of items) {
    const entry = asRecord(item)
    const id = formatId(entry)
    if (!id || models.has(id)) continue
    models.set(id, decodeModel(format, id, entry))
  }

  const next = nextCursor(format, record)
  return {
    models: [...models.values()],
    ...(next !== undefined && { next }),
  }
}

/**
 * Follow paging until the format says stop, a page adds nothing, or the page
 * budget is spent. The fetch is the caller's, so auth and headers are chat's.
 */
export async function collectDiscoveryPages(
  format: DiscoveryFormat,
  fetchPage: (cursor: string | undefined) => Promise<unknown>,
  maxPages = 50,
): Promise<DiscoveredModel[]> {
  const seen = new Map<string, DiscoveredModel>()
  let cursor: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const decoded = decodeDiscoveryPage(format, await fetchPage(cursor))
    let added = 0
    for (const model of decoded.models) {
      if (!seen.has(model.id)) {
        seen.set(model.id, model)
        added++
      }
    }
    cursor = decoded.next
    if (cursor === undefined || added === 0) break
  }
  return [...seen.values()]
}

/**
 * Defaults for a model nothing describes: tools on, text in and out, the ID
 * as the name and unknown limits. Never assume image input - an image in
 * history sent to a text-only model fails every later request.
 */
export function withSafeDefaults(model: DiscoveredModel): DiscoveredModel {
  return {
    ...model,
    name: model.name ?? model.id,
    input: model.input ?? ['text'],
    output: model.output ?? ['text'],
    toolCall: model.toolCall ?? true,
  }
}

// ---------------------------------------------------------------------------
// Per-format reading
// ---------------------------------------------------------------------------

function formatId(entry: Record<string, unknown> | undefined): string | undefined {
  const raw = entry?.id ?? entry?.model_name
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined
}

function nextCursor(
  format: DiscoveryFormat,
  record: Record<string, unknown>,
): string | undefined {
  if (format === 'openai' && record.has_more === true) {
    return typeof record.last_id === 'string' ? record.last_id : undefined
  }
  if (format === 'openrouter' && typeof record.next_page_token === 'string') {
    return record.next_page_token || undefined
  }
  // litellm has no paging.
  return undefined
}

function decodeModel(
  format: DiscoveryFormat,
  id: string,
  entry: Record<string, unknown> | undefined,
): DiscoveredModel {
  const model: DiscoveredModel = { id }
  if (!entry) return model

  switch (format) {
    case 'openai':
      // IDs only: everything else comes from the catalog or defaults.
      break
    case 'openrouter':
      readOpenRouter(model, entry)
      break
    case 'litellm':
      readLiteLlm(model, entry)
      break
  }
  return model
}

function readOpenRouter(model: DiscoveredModel, entry: Record<string, unknown>): void {
  const architecture = asRecord(entry.architecture)
  const input = modalities(architecture?.input_modalities)
  const output = modalities(architecture?.output_modalities)
  if (input) model.input = input
  if (output) model.output = output
  model.contextLimit = positive(entry.context_length) ?? model.contextLimit
  model.maxInputTokens = positive(entry.max_input_tokens) ?? model.maxInputTokens
  model.maxOutputTokens = positive(entry.max_output_tokens) ?? model.maxOutputTokens
  const parameters = entry.supported_parameters
  if (Array.isArray(parameters)) {
    model.reasoning = parameters.includes('reasoning')
    model.toolCall = parameters.includes('tools')
  }
  const pricing = asRecord(entry.pricing)
  const inputPrice = perMillion(pricing?.prompt)
  const outputPrice = perMillion(pricing?.completion)
  if (inputPrice !== undefined || outputPrice !== undefined) {
    model.pricing = { input: inputPrice, output: outputPrice }
  }
}

function readLiteLlm(model: DiscoveredModel, entry: Record<string, unknown>): void {
  const info = asRecord(entry.model_info)
  model.name = typeof entry.model_name === 'string' ? entry.model_name : model.name
  if (typeof info?.mode === 'string') model.mode = info.mode
  model.contextLimit = positive(info?.max_tokens) ?? model.contextLimit
  model.maxInputTokens = positive(info?.max_input_tokens) ?? model.maxInputTokens
  model.maxOutputTokens = positive(info?.max_output_tokens) ?? model.maxOutputTokens
  if (info?.supports_function_calling === true) model.toolCall = true
  if (info?.supports_reasoning === true) model.reasoning = true
  const input: string[] = ['text']
  if (info?.supports_vision === true) input.push('image')
  if (info?.supports_pdf_input === true) input.push('pdf')
  if (input.length > 1) model.input = input
  const inputPrice = perMillion(info?.input_cost_per_token)
  const outputPrice = perMillion(info?.output_cost_per_token)
  if (inputPrice !== undefined || outputPrice !== undefined) {
    model.pricing = { input: inputPrice, output: outputPrice }
  }
}

/** OpenAI-style modality names; `file` is a PDF to the rest of the app. */
function modalities(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const mapped = value
    .filter((item): item is string => typeof item === 'string')
    .map(item => (item === 'file' ? 'pdf' : item))
  return mapped.length > 0 ? mapped : undefined
}

/** Prices arrive as USD per token; the app reports USD per million. */
function perMillion(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed * 1_000_000 : undefined
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}
