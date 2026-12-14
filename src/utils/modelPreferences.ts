/**
 * Favorite and recent model choices for the models.dev picker.
 *
 * Stored in the global config file (alongside `fangEnv`) so `/models` can
 * order the list by what the user uses most. Entries are provider/model pairs
 * because model ids are only unique within a provider.
 *
 * Like `fangEnv`, these helpers touch the config layer, so only call them
 * after `enableConfigs()` has run (e.g. from a command or component body).
 */

import { getGlobalConfig, saveGlobalConfig } from './config.js'

export type ModelRef = {
  providerId: string
  modelId: string
}

/** How many recently used models are remembered. */
export const MAX_RECENT_MODELS = 10

type ModelPreferences = {
  fangRecentModels?: ModelRef[]
  fangFavoriteModels?: ModelRef[]
}

/** Stable identity for a provider/model pair. */
export function modelRefKey(ref: ModelRef): string {
  return `${ref.providerId}\n${ref.modelId}`
}

function sameModel(a: ModelRef, b: ModelRef): boolean {
  return a.providerId === b.providerId && a.modelId === b.modelId
}

function isModelRef(value: unknown): value is ModelRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ModelRef).providerId === 'string' &&
    typeof (value as ModelRef).modelId === 'string'
  )
}

function readPreferences(): Required<ModelPreferences> {
  const config = getGlobalConfig() as ModelPreferences
  return {
    fangRecentModels: Array.isArray(config.fangRecentModels)
      ? config.fangRecentModels.filter(isModelRef)
      : [],
    fangFavoriteModels: Array.isArray(config.fangFavoriteModels)
      ? config.fangFavoriteModels.filter(isModelRef)
      : [],
  }
}

/** Favorited models, most recent favorite first. */
export function getFavoriteModels(): ModelRef[] {
  return readPreferences().fangFavoriteModels
}

/** Recently used models, most recent first. */
export function getRecentModels(): ModelRef[] {
  return readPreferences().fangRecentModels
}

/** Add or remove a favorite. Returns true when it is now a favorite. */
export function toggleFavoriteModel(ref: ModelRef): boolean {
  const favorites = getFavoriteModels()
  const isFavorite = favorites.some(item => sameModel(item, ref))
  const next = isFavorite
    ? favorites.filter(item => !sameModel(item, ref))
    : [ref, ...favorites]
  saveGlobalConfig(config => ({ ...config, fangFavoriteModels: next }))
  return !isFavorite
}

/** Move a model to the front of the recents list, trimming the tail. */
export function addRecentModel(ref: ModelRef): void {
  const next = [
    ref,
    ...getRecentModels().filter(item => !sameModel(item, ref)),
  ].slice(0, MAX_RECENT_MODELS)
  saveGlobalConfig(config => ({ ...config, fangRecentModels: next }))
}
