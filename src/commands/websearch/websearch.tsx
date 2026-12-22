import React, { useState } from 'react'
import {
  Select,
  type OptionWithDescription,
} from '../../components/CustomSelect/select.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { KeyboardShortcutHint } from '../../components/design-system/KeyboardShortcutHint.js'
import { Box, Text } from '../../ink.js'
import { useKeybinding } from '../../keybindings/useKeybinding.js'
import TextInput from '../../components/TextInput.js'
import {
  availableWebSearchProviders,
  getWebSearchProviderCooldown,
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
  getStoredWebSearchApiKey,
  setStoredWebSearchApiKey,
  type WebSearchSelection,
} from '../../utils/webSearchSettings.js'
import { useTerminalSize } from '../../hooks/useTerminalSize.js'

/**
 * `/websearch` - pick a web search provider (or automatic/random/disabled).
 * For API providers, also lets the user paste an API key so setup is easy.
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
  const cooldown = getWebSearchProviderCooldown(provider.id)
  const suffix = cooldown
    ? ` (cooldown ${Math.max(1, Math.ceil((cooldown.until - Date.now()) / 1000))}s)`
    : ''
  if (provider.id === 'searxng') {
    return (process.env.SEARXNG_URL ? 'instance configured' : 'needs SEARXNG_URL') + suffix
  }
  if (provider.env) {
    if (process.env[provider.env]) return `API key set (env)${suffix}`
    if (getStoredWebSearchApiKey(provider.id)) return `API key saved${suffix}`
    return `needs ${provider.env}${suffix}`
  }
  return `built in${suffix}`
}

function needsKey(provider: WebSearchProvider): boolean {
  if (!provider.env) return false
  return !process.env[provider.env] && !getStoredWebSearchApiKey(provider.id)
}

export function WebSearchSettings({ onDone }: Props): React.ReactNode {
  const { columns } = useTerminalSize()
  const [selection] = useState<WebSearchSelection>(() => getWebSearchSelection())
  const [pendingProvider, setPendingProvider] = useState<WebSearchProvider | null>(null)
  const [keyValue, setKeyValue] = useState('')
  const [keyCursorOffset, setKeyCursorOffset] = useState(0)
  const [keyError, setKeyError] = useState<string | undefined>()

  const availableIds = new Set(
    availableWebSearchProviders().map(provider => provider.id),
  )
  const currentValue = selection === false ? 'off' : (selection ?? 'auto')

  const options: OptionWithDescription<string>[] = [
    {
      label: (
        <Text>
          Automatic <Text dimColor>- free providers first, API fallback</Text>
        </Text>
      ),
      value: 'auto',
    },
    {
      label: (
        <Text>
          Random <Text dimColor>- fail over on rate limits</Text>
        </Text>
      ),
      value: 'random',
    },
    ...WEB_SEARCH_PROVIDERS.map(provider => ({
      label: (
        <Text>
          {availableIds.has(provider.id) ? (
            <Text color="success">* </Text>
          ) : (
            <Text>  </Text>
          )}
          {provider.name} <Text dimColor>- {providerStatus(provider)}</Text>
        </Text>
      ),
      value: provider.id,
    })),
    {
      label: <Text color="error">Disable web search</Text>,
      value: 'off',
    },
  ]

  function applySelection(next: WebSearchSelection): void {
    setWebSearchSelection(next)
    onDone(
      next === false
        ? 'Web search disabled'
        : `Web search set to ${selectionLabel(next)}`,
    )
  }

  function handleSelect(value: string): void {
    const next: WebSearchSelection =
      value === 'auto' ? undefined : value === 'off' ? false : value
    if (typeof next === 'string' && next !== 'random') {
      const provider = WEB_SEARCH_PROVIDERS.find(p => p.id === next)
      if (provider && needsKey(provider)) {
        setPendingProvider(provider)
        setKeyValue('')
        setKeyCursorOffset(0)
        setKeyError(undefined)
        return
      }
    }
    applySelection(next)
  }

  function submitKey(value: string): void {
    if (!pendingProvider) return
    const apiKey = value.trim()
    if (!apiKey) {
      setKeyError('API key cannot be empty. Paste a key, or press Esc to go back.')
      return
    }
    const result = setStoredWebSearchApiKey(pendingProvider.id, apiKey)
    if (!result.success) {
      setKeyError('Could not save the API key to secure storage.')
      return
    }
    setWebSearchSelection(pendingProvider.id)
    onDone(
      `Web search set to ${pendingProvider.name} (API key saved)` +
        (result.warning ? ` - ${result.warning}` : ''),
    )
  }

  useKeybinding('confirm:no', () => {
    if (pendingProvider) {
      setPendingProvider(null)
      setKeyError(undefined)
    } else {
      onDone()
    }
  }, { context: 'Settings', isActive: pendingProvider !== null })

  if (pendingProvider) {
    const envVar = pendingProvider.env ?? 'API key'
    return (
      <Dialog
        title="Web search"
        subtitle={`${pendingProvider.name} - API key`}
        onCancel={() => {
          setPendingProvider(null)
          setKeyError(undefined)
        }}
        inputGuide={() => (
          <Box gap={2}>
            <KeyboardShortcutHint shortcut="Enter" action="save key" />
            <KeyboardShortcutHint shortcut="Esc" action="back" />
          </Box>
        )}
      >
        <Box flexDirection="column" gap={1}>
          <Text>
            Paste your {pendingProvider.name} API key ({envVar}). It is stored
            in secure storage and used for web search.
          </Text>
          {keyError ? <Text color="error">{keyError}</Text> : null}
          <Box flexDirection="row" gap={1}>
            <Text>API key &gt;</Text>
            <TextInput
              value={keyValue}
              onChange={setKeyValue}
              onSubmit={submitKey}
              focus={true}
              showCursor={true}
              mask="*"
              placeholder="Paste key..."
              columns={Math.max(20, columns - 16)}
              cursorOffset={keyCursorOffset}
              onChangeCursorOffset={setKeyCursorOffset}
            />
          </Box>
        </Box>
      </Dialog>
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
          Free built-in engines are tried first to minimize credit usage. API
          providers are used as fallback, or when you explicitly select one
          (you'll be prompted for a key if needed).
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
