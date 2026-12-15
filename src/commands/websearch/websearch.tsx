import React, { useState } from 'react'
import {
  Select,
  type OptionWithDescription,
} from '../../components/CustomSelect/select.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { Box, Text } from '../../ink.js'
import {
  availableWebSearchProviders,
  WEB_SEARCH_PROVIDERS,
  type WebSearchProvider,
} from '../../services/websearch/index.js'
import type {
  LocalJSXCommandCall,
  LocalJSXCommandOnDone,
} from '../../types/command.js'
import {
  getWebSearchSelection,
  setWebSearchSelection,
  type WebSearchSelection,
} from '../../utils/webSearchSettings.js'

/**
 * `/websearch` - the Fang equivalent of upstream's provider-selection form:
 * pick a provider, ask for random failover, or disable web search.
 */

type Props = {
  onDone: LocalJSXCommandOnDone
}

function selectionLabel(selection: WebSearchSelection): string {
  if (selection === false) return 'disabled'
  if (selection === 'random') return 'random provider'
  if (selection) {
    return (
      WEB_SEARCH_PROVIDERS.find(provider => provider.id === selection)?.name ??
      selection
    )
  }
  return 'automatic'
}

function providerStatus(provider: WebSearchProvider): string {
  if (provider.id === 'searxng') {
    return process.env.SEARXNG_URL ? 'instance configured' : 'needs SEARXNG_URL'
  }
  if (provider.env) {
    return process.env[provider.env] ? 'API key set' : `needs ${provider.env}`
  }
  return 'built in'
}

export function WebSearchSettings({ onDone }: Props): React.ReactNode {
  const [selection] = useState<WebSearchSelection>(() =>
    getWebSearchSelection(),
  )
  const availableIds = new Set(
    availableWebSearchProviders().map(provider => provider.id),
  )
  const currentValue =
    selection === false ? 'off' : (selection ?? 'auto')

  const options: OptionWithDescription<string>[] = [
    {
      label: (
        <Text>
          Automatic <Text dimColor>· first available provider</Text>
        </Text>
      ),
      value: 'auto',
    },
    {
      label: (
        <Text>
          Random <Text dimColor>· fail over on rate limits</Text>
        </Text>
      ),
      value: 'random',
    },
    ...WEB_SEARCH_PROVIDERS.map(provider => ({
      label: (
        <Text>
          {availableIds.has(provider.id) ? (
            <Text color="success">✓ </Text>
          ) : (
            <Text>  </Text>
          )}
          {provider.name} <Text dimColor>· {providerStatus(provider)}</Text>
        </Text>
      ),
      value: provider.id,
    })),
    {
      label: <Text color="error">Disable web search</Text>,
      value: 'off',
    },
  ]

  function handleSelect(value: string): void {
    const next: WebSearchSelection =
      value === 'auto' ? undefined : value === 'off' ? false : value
    setWebSearchSelection(next)
    onDone(
      next === false
        ? 'Web search disabled'
        : `Web search set to ${selectionLabel(next)}`,
    )
  }

  return (
    <Dialog
      title="Web search"
      subtitle={`Current: ${selectionLabel(selection)}`}
      onCancel={() => onDone()}
    >
      <Box flexDirection="column" gap={1}>
        <Text dimColor>
          API providers are used first when their key is set; built-in engines
          need no key. Random fails over between providers.
        </Text>
        <Select
          options={options}
          defaultFocusValue={currentValue}
          onChange={handleSelect}
          onCancel={() => onDone()}
        />
      </Box>
    </Dialog>
  )
}

export const call: LocalJSXCommandCall = async onDone => {
  return <WebSearchSettings onDone={onDone} />
}
