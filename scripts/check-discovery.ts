#!/usr/bin/env bun
/**
 * Self-checks for gateway model discovery (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-discovery.ts
 */
import {
  collectDiscoveryPages,
  decodeDiscoveryPage,
  discoveryUrl,
  withSafeDefaults,
} from '../src/services/ai/discovery.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

// --- list URL ---------------------------------------------------------------
check(
  'openai reads next to the base URL',
  discoveryUrl('https://ai.acme.com/v1', { format: 'openai' }) === 'https://ai.acme.com/v1/models',
)
check(
  'openrouter reads next to the base URL',
  discoveryUrl('https://ai.acme.com/v1', { format: 'openrouter' }) === 'https://ai.acme.com/v1/models',
)
check(
  'litellm reads /v1/model/info without a doubled /v1',
  discoveryUrl('https://ai.acme.com/v1', { format: 'litellm' }) === 'https://ai.acme.com/v1/model/info',
)
check(
  'an explicit path is on the host, not under the base path',
  discoveryUrl('https://ai.acme.com/v1', { format: 'openai', path: '/models' }) === 'https://ai.acme.com/models',
)
check(
  'a query in the path is kept',
  discoveryUrl('https://ai.acme.com/v1', { format: 'openai', path: '/v1/models?team=coding' }) === 'https://ai.acme.com/v1/models?team=coding',
)
check('a path never changes the host', discoveryUrl('https://ai.acme.com/v1', { format: 'openai', path: '/models' })!.startsWith('https://ai.acme.com/'))
check('a relative path is rejected', discoveryUrl('https://ai.acme.com/v1', { format: 'openai', path: 'models' }) === undefined)
check('an invalid base URL is rejected', discoveryUrl('not a url', { format: 'openai' }) === undefined)

// --- openai format ----------------------------------------------------------
const openaiPage = decodeDiscoveryPage('openai', {
  object: 'list',
  data: [
    { id: 'gpt-6', object: 'model', owned_by: 'openai' },
    { id: 'gpt-6', object: 'model' },
    { id: '' },
    { object: 'model' },
    { id: 'acme-coder', extra: { ignored: true } },
  ],
})
check('openai reads ids only', openaiPage.models.length === 2 && openaiPage.models[0]!.id === 'gpt-6' && openaiPage.models[1]!.id === 'acme-coder')
check('openai leaves metadata unknown, not false', openaiPage.models[0]!.toolCall === undefined && openaiPage.models[0]!.input === undefined)
check('openai has no paging cursor by default', openaiPage.next === undefined)

let htmlFailed = false
try {
  decodeDiscoveryPage('openai', '<html>not a list</html>')
} catch {
  htmlFailed = true
}
check('a non-list body fails the load', htmlFailed)

// --- openrouter format ------------------------------------------------------
const openrouterPage = decodeDiscoveryPage('openrouter', {
  data: [
    {
      id: 'anthropic/claude-x',
      context_length: 200000,
      max_input_tokens: 180000,
      max_output_tokens: 8192,
      architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] },
      supported_parameters: ['tools', 'reasoning'],
      pricing: { prompt: '0.000003', completion: '0.000015' },
    },
  ],
  next_page_token: 'page-2',
})
const routerModel = openrouterPage.models[0]!
check('openrouter reads limits', routerModel.contextLimit === 200000 && routerModel.maxInputTokens === 180000 && routerModel.maxOutputTokens === 8192)
check('openrouter maps file to pdf', JSON.stringify(routerModel.input) === JSON.stringify(['text', 'image', 'pdf']))
check('openrouter reads capabilities', routerModel.reasoning === true && routerModel.toolCall === true)
check('openrouter converts prices to per million', routerModel.pricing?.input === 3 && routerModel.pricing?.output === 15)
check('openrouter reports its cursor', openrouterPage.next === 'page-2')

// --- litellm format ---------------------------------------------------------
const litellmPage = decodeDiscoveryPage('litellm', {
  data: [
    {
      model_name: 'acme-chat',
      model_info: {
        mode: 'chat',
        max_tokens: 131072,
        max_output_tokens: 16384,
        supports_function_calling: true,
        supports_vision: true,
        supports_pdf_input: true,
        input_cost_per_token: 0.000001,
        output_cost_per_token: 0.000002,
      },
    },
    { model_name: 'embed-1', model_info: { mode: 'embedding' } },
  ],
})
const chatModel = litellmPage.models[0]!
check('litellm reads the model name', chatModel.name === 'acme-chat')
check('litellm reads mode and limits', chatModel.mode === 'chat' && chatModel.contextLimit === 131072 && chatModel.maxOutputTokens === 16384)
check('litellm reads modalities', JSON.stringify(chatModel.input) === JSON.stringify(['text', 'image', 'pdf']))
check('litellm converts prices', chatModel.pricing?.input === 1 && chatModel.pricing?.output === 2)
check('litellm keeps the embedding mode for the caller to drop', litellmPage.models[1]!.mode === 'embedding')

// --- paging -----------------------------------------------------------------
const requested: Array<string | undefined> = []
const models = await collectDiscoveryPages('openai', async cursor => {
  requested.push(cursor)
  if (cursor === undefined) return { data: [{ id: 'a' }], has_more: true, last_id: 'a' }
  if (cursor === 'a') return { data: [{ id: 'a' }, { id: 'b' }], has_more: true, last_id: 'b' }
  return { data: [{ id: 'b' }], has_more: false }
})
check('paging follows the cursor', requested.join(',') === ',a,b')
check('paging deduplicates across pages', JSON.stringify(models.map(m => m.id)) === JSON.stringify(['a', 'b']))

let calls = 0
await collectDiscoveryPages(
  'openai',
  async () => {
    calls++
    return { data: [{ id: `m${calls}` }], has_more: true, last_id: `m${calls}` }
  },
  3,
)
check('paging stops at the page budget', calls === 3)

// --- defaults ---------------------------------------------------------------
const described = withSafeDefaults({ id: 'acme-coder', contextLimit: 131072 })
check('defaults fill name and text-only', described.name === 'acme-coder' && JSON.stringify(described.input) === JSON.stringify(['text']) && JSON.stringify(described.output) === JSON.stringify(['text']))
check('defaults leave tools on', described.toolCall === true)
check('defaults keep reported values', described.contextLimit === 131072)
const vision = withSafeDefaults({ id: 'v', input: ['text', 'image'], toolCall: false })
check('defaults never override reported values', JSON.stringify(vision.input) === JSON.stringify(['text', 'image']) && vision.toolCall === false)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
