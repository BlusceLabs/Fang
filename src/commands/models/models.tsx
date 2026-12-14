import React, { useEffect, useMemo, useState } from 'react'
import { ConfigurableShortcutHint } from '../../components/ConfigurableShortcutHint.js'
import {
  Select,
  type OptionWithDescription,
} from '../../components/CustomSelect/select.js'
import { Byline } from '../../components/design-system/Byline.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { KeyboardShortcutHint } from '../../components/design-system/KeyboardShortcutHint.js'
import { orderedProviders } from '../../components/OtherProvidersPicker.js'
import { Spinner } from '../../components/Spinner.js'
import type { ExitState } from '../../hooks/useExitOnCtrlCDWithKeybindings.js'
import { Box, Text, useInput } from '../../ink.js'
import {
  getModelsCatalog,
  type ModelsDevCatalog,
  type ModelsDevProvider,
} from '../../services/ai/modelsDev.js'
import type {
  LocalJSXCommandCall,
  LocalJSXCommandOnDone,
} from '../../types/command.js'
import { setTokenEnvOverrides } from '../../utils/fangEnv.js'
import {
  addRecentModel,
  getFavoriteModels,
  getRecentModels,
  modelRefKey,
  toggleFavoriteModel,
  type ModelRef,
} from '../../utils/modelPreferences.js'
import {
  getStoredProviderApiKeys,
  type ProviderApiKeys,
} from '../../utils/providerCredentials.js'

/**
 * `/models` — switch the active model across every connected provider.
 *
 * The catalog and model list come from models.dev (the same source as
 * `/connect`). A provider counts as connected when it has a key saved by
 * `/connect`, when one of its environment variables is present, or when it
 * is the configured provider. FANG_API_KEY, when set, overrides every key at
 * request time. Selecting a model persists FANG_PROVIDER / FANG_MODEL through
 * the `fangEnv` overrides, which `getLanguageModel()` reads.
 *
 * The first row is a live search field; favorites (`f` on a model row) and
 * recently used models are floated to the top of the list.
 */

type ModelEntry = {
  key: string
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  contextLimit?: number
  ref: ModelRef
}

type Props = {
  initialFilter?: string
  onDone: LocalJSXCommandOnDone
}

/** How many rows of the model list are visible at once. */
const MODEL_VIEWPORT = 12

function providerName(provider: ModelsDevProvider): string {
  return provider.name ?? provider.id
}

function providerEnvVars(provider: ModelsDevProvider): string[] {
  return provider.env ?? []
}

function contextLabel(limit: number | undefined): string | undefined {
  if (!limit || limit <= 0) return undefined
  return `${Math.round(limit / 1000)}k ctx`
}

export function ModelsFlow({
  initialFilter = '',
  onDone,
}: Props): React.ReactNode {
  const [catalog, setCatalog] = useState<ModelsDevCatalog | null>(null)
  const [loadError, setLoadError] = useState<string | undefined>()
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [storedKeys] = useState<ProviderApiKeys>(() =>
    getStoredProviderApiKeys(),
  )
  const [favorites, setFavorites] = useState<ModelRef[]>(() =>
    getFavoriteModels(),
  )
  const [recents, setRecents] = useState<ModelRef[]>(() => getRecentModels())
  const [query, setQuery] = useState(initialFilter)
  const [focusedValue, setFocusedValue] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()

  useEffect(() => {
    let cancelled = false
    setCatalog(null)
    setLoadError(undefined)
    getModelsCatalog()
      .then(nextCatalog => {
        if (!cancelled) setCatalog(nextCatalog)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setLoadError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      cancelled = true
    }
  }, [loadAttempt])

  const configuredProviderId = process.env.FANG_PROVIDER?.toLowerCase()
  const configuredModelId = process.env.FANG_MODEL

  // Mirrors resolveModelConfig(): explicit provider, else the provider that
  // lists FANG_MODEL, else anthropic. The effective model is the configured
  // one or the provider's first model.
  const effectiveProviderId = useMemo(() => {
    if (configuredProviderId) return configuredProviderId
    if (!catalog) return undefined
    if (configuredModelId) {
      for (const provider of Object.values(catalog)) {
        if (provider.models[configuredModelId]) return provider.id
      }
    }
    return 'anthropic'
  }, [catalog, configuredProviderId, configuredModelId])

  const effectiveModelId =
    configuredModelId ??
    (effectiveProviderId && catalog
      ? Object.keys(catalog[effectiveProviderId]?.models ?? {})[0]
      : undefined)

  const connectedIds = useMemo(() => {
    const ids = new Set<string>()
    if (!catalog) return ids
    // Keep an explicitly configured provider in the list even without a key,
    // so the user can see and switch away from it. The implicit anthropic
    // default only appears once it has credentials.
    if (
      (configuredProviderId || configuredModelId) &&
      effectiveProviderId &&
      catalog[effectiveProviderId]
    ) {
      ids.add(effectiveProviderId)
    }
    for (const provider of Object.values(catalog)) {
      if (
        storedKeys[provider.id.toLowerCase()] ||
        providerEnvVars(provider).some(name => process.env[name])
      ) {
        ids.add(provider.id)
      }
    }
    return ids
  }, [
    catalog,
    storedKeys,
    effectiveProviderId,
    configuredProviderId,
    configuredModelId,
  ])

  const allEntries = useMemo(() => {
    if (!catalog) return []
    const entries: ModelEntry[] = []
    for (const provider of orderedProviders(catalog)) {
      if (!connectedIds.has(provider.id)) continue
      const models = Object.values(provider.models).sort((a, b) => {
        const released = (b.release_date ?? '').localeCompare(
          a.release_date ?? '',
        )
        if (released !== 0) return released
        return (a.name ?? a.id).localeCompare(b.name ?? b.id)
      })
      for (const model of models) {
        const ref: ModelRef = {
          providerId: provider.id,
          modelId: model.id,
        }
        entries.push({
          key: modelRefKey(ref),
          providerId: provider.id,
          providerName: providerName(provider),
          modelId: model.id,
          modelName: model.name ?? model.id,
          contextLimit: model.limit?.context,
          ref,
        })
      }
    }
    return entries
  }, [catalog, connectedIds])

  // Every whitespace-separated token must match somewhere, so
  // "gpt openai" and "sonnet 4.6" both work.
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  const hasFilter = tokens.length > 0
  const filterKey = tokens.join(' ')

  const sortedEntries = useMemo(() => {
    const favoriteKeys = new Set(favorites.map(modelRefKey))
    const recentRank = new Map(
      recents.map((ref, index) => [modelRefKey(ref), index]),
    )
    const filterTokens = filterKey.split(' ').filter(Boolean)
    const filtered =
      filterTokens.length > 0
        ? allEntries.filter(entry => {
            const haystack =
              `${entry.modelName} ${entry.modelId} ${entry.providerName}`.toLowerCase()
            return filterTokens.every(token => haystack.includes(token))
          })
        : allEntries
    // Stable sort: within the same rank the catalog order is preserved.
    return [...filtered].sort((a, b) => {
      const favoriteDelta =
        (favoriteKeys.has(a.key) ? 0 : 1) - (favoriteKeys.has(b.key) ? 0 : 1)
      if (favoriteDelta !== 0) return favoriteDelta
      // Recents only lead when the user is not actively filtering.
      if (filterTokens.length > 0) return 0
      return (
        (recentRank.get(a.key) ?? Number.MAX_SAFE_INTEGER) -
        (recentRank.get(b.key) ?? Number.MAX_SAFE_INTEGER)
      )
    })
  }, [allEntries, filterKey, favorites, recents])

  const favoriteKeys = useMemo(
    () => new Set(favorites.map(modelRefKey)),
    [favorites],
  )

  const entryByKey = useMemo(
    () => new Map(sortedEntries.map(entry => [entry.key, entry])),
    [sortedEntries],
  )

  const focusedEntry = focusedValue
    ? entryByKey.get(focusedValue)
    : undefined

  useInput(
    (input, _key, event) => {
      if (input !== 'f' || !focusedEntry) return
      event.stopImmediatePropagation()
      const nowFavorite = toggleFavoriteModel(focusedEntry.ref)
      setFavorites(getFavoriteModels())
      setNotice(
        `${nowFavorite ? 'Favorited' : 'Unfavorited'} ${focusedEntry.modelName}`,
      )
    },
    { isActive: focusedEntry !== undefined },
  )

  function handleCancel(): void {
    // In the search field, Esc clears the filter first.
    if (!focusedEntry && query) {
      setQuery('')
      return
    }
    onDone()
  }

  function openConnect(): void {
    onDone(undefined, {
      display: 'skip',
      nextInput: '/connect',
      submitNextInput: true,
    })
  }

  function handleSelect(value: string): void {
    if (value === '__search') return
    if (value === '__connect') {
      openConnect()
      return
    }
    const entry = entryByKey.get(value)
    if (!entry) return
    addRecentModel(entry.ref)
    setRecents(getRecentModels())
    setTokenEnvOverrides({
      FANG_PROVIDER: entry.providerId,
      FANG_MODEL: entry.modelId,
    })
    const overrideNote = process.env.FANG_API_KEY
      ? ' · FANG_API_KEY override active'
      : ''
    onDone(
      `Model set to ${entry.modelName} · ${entry.providerName}${overrideNote}`,
    )
  }

  function renderInputGuide(exitState: ExitState): React.ReactNode {
    if (exitState.pending) {
      return <Text>Press {exitState.keyName} again to exit</Text>
    }
    return (
      <Byline>
        {focusedEntry ? (
          <KeyboardShortcutHint shortcut="Enter" action="select" />
        ) : (
          <Text>type to filter</Text>
        )}
        {focusedEntry ? (
          <KeyboardShortcutHint
            shortcut="f"
            action={
              favoriteKeys.has(focusedEntry.key) ? 'unfavorite' : 'favorite'
            }
          />
        ) : null}
        <ConfigurableShortcutHint
          action="confirm:no"
          context="Confirmation"
          fallback="Esc"
          description={!focusedEntry && query ? 'clear filter' : 'cancel'}
        />
      </Byline>
    )
  }

  const subtitle = loadError
    ? 'Provider catalog unavailable'
    : !catalog
      ? 'Loading models from models.dev…'
      : allEntries.length === 0
        ? 'No providers connected'
        : `${sortedEntries.length} of ${allEntries.length} models · ${
            connectedIds.size
          } provider${connectedIds.size === 1 ? '' : 's'}${
            hasFilter ? ` · filter “${query.trim()}”` : ''
          }`

  if (loadError) {
    return (
      <Dialog
        title="Select model"
        subtitle="Provider catalog unavailable"
        onCancel={() => onDone()}
      >
        <Box flexDirection="column" gap={1}>
          <Text color="error">
            Could not load the models.dev catalog: {loadError}
          </Text>
          <Select
            options={[
              { label: <Text>Try again</Text>, value: 'retry' },
              { label: <Text dimColor>Cancel</Text>, value: 'cancel' },
            ]}
            defaultFocusValue="retry"
            onChange={(value: string) => {
              if (value === 'retry') setLoadAttempt(attempt => attempt + 1)
              else onDone()
            }}
            onCancel={() => onDone()}
          />
        </Box>
      </Dialog>
    )
  }

  if (!catalog) {
    return (
      <Dialog
        title="Select model"
        subtitle="Loading models from models.dev…"
        onCancel={() => onDone()}
      >
        <Box>
          <Spinner />
          <Text>Loading models…</Text>
        </Box>
      </Dialog>
    )
  }

  if (allEntries.length === 0) {
    return (
      <Dialog
        title="Select model"
        subtitle="No providers connected"
        onCancel={() => onDone()}
      >
        <Box flexDirection="column" gap={1}>
          <Text>No providers are connected yet.</Text>
          <Text dimColor>
            Run <Text color="suggestion">/connect</Text> to add a provider and
            API key, or export an environment variable such as OPENAI_API_KEY.
          </Text>
          {process.env.FANG_API_KEY ? (
            <Text dimColor>
              FANG_API_KEY is already set; choose a provider to use it with.
            </Text>
          ) : null}
          <Select
            options={[
              {
                label: <Text>Connect a provider…</Text>,
                value: '__connect',
              },
              { label: <Text dimColor>Cancel</Text>, value: '__cancel' },
            ]}
            defaultFocusValue="__connect"
            onChange={(value: string) => {
              if (value === '__connect') openConnect()
              else onDone()
            }}
            onCancel={() => onDone()}
          />
        </Box>
      </Dialog>
    )
  }

  const options: OptionWithDescription<string>[] = [
    {
      type: 'input',
      label: 'Search',
      value: '__search',
      placeholder: 'Filter by model or provider…',
      initialValue: query,
      onChange: setQuery,
      // Enter on the search row is a no-op, not a request to close.
      allowEmptySubmitToCancel: true,
    },
    ...sortedEntries.map(entry => {
      const isCurrent =
        Boolean(effectiveModelId) &&
        entry.modelId === effectiveModelId &&
        (!effectiveProviderId ||
          entry.providerId.toLowerCase() === effectiveProviderId)
      const context = contextLabel(entry.contextLimit)
      return {
        label: (
          <Text>
            {favoriteKeys.has(entry.key) ? (
              <Text color="warning">★ </Text>
            ) : null}
            {entry.modelName}
            {isCurrent ? <Text color="success"> · current</Text> : null}
            <Text dimColor>
              {' '}
              · {entry.providerName}
              {context ? ` · ${context}` : ''}
            </Text>
          </Text>
        ),
        value: entry.key,
      }
    }),
    {
      label: <Text color="suggestion">＋ Connect a provider…</Text>,
      value: '__connect',
    },
  ]

  return (
    <Dialog
      title="Select model"
      subtitle={subtitle}
      onCancel={handleCancel}
      inputGuide={renderInputGuide}
    >
      <Box flexDirection="column" gap={1}>
        {notice ? <Text color="warning">{notice}</Text> : null}
        {process.env.FANG_API_KEY ? (
          <Text dimColor>
            FANG_API_KEY is set and will be used for requests. Run /connect to
            add another provider.
          </Text>
        ) : null}
        {sortedEntries.length === 0 && hasFilter ? (
          <Text dimColor>No models match “{query.trim()}”.</Text>
        ) : null}
        <Select
          visibleOptionCount={MODEL_VIEWPORT}
          options={options}
          onChange={handleSelect}
          onCancel={handleCancel}
          onFocus={(value: string) => {
            setFocusedValue(value)
            setNotice(undefined)
          }}
        />
      </Box>
    </Dialog>
  )
}

export const call: LocalJSXCommandCall = async (onDone, _context, args) => {
  return <ModelsFlow initialFilter={args.trim()} onDone={onDone} />
}
