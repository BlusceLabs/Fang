import React, { useMemo, useState } from 'react'
import { Box, Text } from '../ink.js'
import type { ModelsDevModel, ModelsDevProvider } from '../../services/ai/modelsDev.js'

/**
 * Provider picker backed by the models.dev catalog.
 *
 * Two panes: the provider list (left) and the selected provider's models
 * (right). Selecting a model reports the provider id and model id so the
 * caller can persist them (FANG_PROVIDER / FANG_MODEL).
 */

export interface ProviderSelection {
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  /** API key env var declared by the provider, if any. */
  envVars: string[]
  baseUrl?: string
}

type Props = {
  catalog: Record<string, ModelsDevProvider>
  onSelect(selection: ProviderSelection): void
  onCancel?(): void
}

export function OtherProvidersPicker({
  catalog,
  onSelect,
  onCancel,
}: Props): React.ReactNode {
  const providers = useMemo(
    () =>
      Object.values(catalog).sort((a, b) =>
        (a.name ?? a.id).localeCompare(b.name ?? b.id),
      ),
    [catalog],
  )
  const [providerIndex, setProviderIndex] = useState(0)
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return providers
    return providers.filter(
      p =>
        (p.name ?? p.id).toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q),
    )
  }, [providers, query])

  const active = filtered[Math.min(providerIndex, Math.max(filtered.length - 1, 0))]
  const models: ModelsDevModel[] = active
    ? Object.values(active.models).sort((a, b) =>
        (a.name ?? a.id).localeCompare(b.name ?? b.id),
      )
    : []

  return (
    <Box flexDirection="column" gap={1} marginTop={1}>
      <Text bold>Other providers · {providers.length} from models.dev</Text>
      <Box flexDirection="row" gap={2}>
        <Box flexDirection="column" width={40}>
          <Text dimColor>Provider</Text>
          {filtered.map((p, i) => (
            <Text key={p.id} color={i === providerIndex ? 'claude' : undefined}>
              {i === providerIndex ? '> ' : '  '}
              {p.name ?? p.id} <Text dimColor>({p.id})</Text>
            </Text>
          ))}
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <Text dimColor>Models</Text>
          {models.map(m => (
            <Text key={m.id}>
              {'  '}
              {m.name ?? m.id}
              {m.limit?.context ? (
                <Text dimColor> · {Math.round(m.limit.context / 1000)}k ctx</Text>
              ) : null}
            </Text>
          ))}
        </Box>
      </Box>
      <Text dimColor>
        Set FANG_PROVIDER and FANG_MODEL to choose one. Keys come from the
        provider's env var (see models.dev).
      </Text>
      {active && (
        <Text>
          Selected provider: <Text bold>{active.name ?? active.id}</Text>
          {active.env?.length ? ` · key: ${active.env.join(' / ')}` : ''}
        </Text>
      )}
    </Box>
  )
}
