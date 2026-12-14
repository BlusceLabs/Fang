/**
 * Fang's AI SDK layer.
 *
 * `provider` resolves the configured language model, `convert` maps between
 * internal message shapes and AI SDK `ModelMessage`s, and `query` performs
 * streaming / non-streaming model calls.
 */
export {
  getLanguageModel,
  getModelId,
  getModelLimits,
  getProviderEntry,
  getProviderName,
  providerFamily,
  resolveModelConfig,
  type FangProviderFamily,
} from './provider.js'
export {
  clearModelsCatalogCache,
  findModel,
  firstModel,
  getModelsCatalog,
  listProviderIds,
  MODELS_DEV_URL,
  type ModelsDevCatalog,
  type ModelsDevModel,
  type ModelsDevProvider,
} from './modelsDev.js'
export {
  mapFinishReason,
  mapUsage,
  toModelMessages,
  type InternalContentBlock,
  type InternalMessage,
  type InternalUsage,
} from './convert.js'
export {
  queryStream,
  queryText,
  type FangQueryOptions,
  type FangQueryResult,
  type FangStreamHandlers,
  type FangToolCall,
  type FangToolDef,
} from './query.js'
