import React, { useEffect, useMemo, useState } from 'react'
import { ConfigurableShortcutHint } from '../../components/ConfigurableShortcutHint.js'
import { Select, type OptionWithDescription } from '../../components/CustomSelect/select.js'
import { Byline } from '../../components/design-system/Byline.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { KeyboardShortcutHint } from '../../components/design-system/KeyboardShortcutHint.js'
import { orderedProviders } from '../../components/OtherProvidersPicker.js'
import { Spinner } from '../../components/Spinner.js'
import TextInput from '../../components/TextInput.js'
import type { ExitState } from '../../hooks/useExitOnCtrlCDWithKeybindings.js'
import { useTerminalSize } from '../../hooks/useTerminalSize.js'
import { Box, Text } from '../../ink.js'
import { useKeybinding } from '../../keybindings/useKeybinding.js'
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
  getStoredProviderApiKeys,
  removeStoredProviderApiKey,
  setStoredProviderApiKey,
  type ProviderApiKeys,
} from '../../utils/providerCredentials.js'

/**
 * `/connect` — pick an AI provider, save its credentials, and choose a model.
 *
 * The provider list and every model come from models.dev. API keys are stored
 * per provider in secure storage (`fangApiKeys`), so FANG_API_KEY stays
 * optional. Providers with several environment variables (Bedrock, Azure,
 * Vertex…) are configured through those variables instead.
 */

type BackTarget = 'providers' | 'manage' | 'external'

type Step =
  | { kind: 'loading' }
  | { kind: 'load-error'; message: string }
  | { kind: 'providers' }
  | { kind: 'search-providers' }
  | { kind: 'manage'; providerId: string }
  | { kind: 'key'; providerId: string; backTo: 'providers' | 'manage' }
  | { kind: 'external'; providerId: string }
  | { kind: 'models'; providerId: string; backTo: BackTarget }
  | { kind: 'search-models'; providerId: string; backTo: BackTarget }

type Props = {
  initialArg?: string
  onDone: LocalJSXCommandOnDone
}

const PROVIDER_VIEWPORT = 12
const MODEL_VIEWPORT = 10

function providerName(provider: ModelsDevProvider): string {
  return provider.name ?? provider.id
}

function providerEnvVars(provider: ModelsDevProvider): string[] {
  return provider.env ?? []
}

function presentEnvVars(provider: ModelsDevProvider): string[] {
  return providerEnvVars(provider).filter(name => Boolean(process.env[name]))
}

function storedKeyFor(
  provider: ModelsDevProvider,
  storedKeys: ProviderApiKeys,
): string | undefined {
  return storedKeys[provider.id.toLowerCase()]
}

function isConnected(
  provider: ModelsDevProvider,
  storedKeys: ProviderApiKeys,
): boolean {
  return (
    Boolean(storedKeyFor(provider, storedKeys)) ||
    Boolean(process.env.FANG_API_KEY) ||
    presentEnvVars(provider).length > 0
  )
}

function providerMarker(
  provider: ModelsDevProvider,
  storedKeys: ProviderApiKeys,
): string | undefined {
  if (storedKeyFor(provider, storedKeys)) return 'key saved'
  const present = presentEnvVars(provider)
  if (present.length > 0) return `env: ${present.join(', ')}`
  if (process.env.FANG_API_KEY) return 'FANG_API_KEY'
  return undefined
}

function matchingProvider(
  catalog: ModelsDevCatalog,
  value: string,
): ModelsDevProvider | undefined {
  const needle = value.trim().toLowerCase()
  if (!needle) return undefined
  return (
    catalog[needle] ??
    Object.values(catalog).find(
      provider => (provider.name ?? '').toLowerCase() === needle,
    )
  )
}

function entryForProvider(
  provider: ModelsDevProvider,
  storedKeys: ProviderApiKeys,
): Step {
  if (isConnected(provider, storedKeys)) {
    return { kind: 'manage', providerId: provider.id }
  }
  const envVars = providerEnvVars(provider)
  if (envVars.length > 1) {
    return { kind: 'external', providerId: provider.id }
  }
  if (envVars.length === 1) {
    return { kind: 'key', providerId: provider.id, backTo: 'providers' }
  }
  return { kind: 'models', providerId: provider.id, backTo: 'providers' }
}

function providerForStep(
  catalog: ModelsDevCatalog,
  step: Step,
): ModelsDevProvider | undefined {
  switch (step.kind) {
    case 'manage':
    case 'key':
    case 'external':
    case 'models':
    case 'search-models':
      return catalog[step.providerId]
    default:
      return undefined
  }
}

function backLabel(step: { backTo: BackTarget }): string {
  switch (step.backTo) {
    case 'manage':
      return 'back to connection'
    case 'external':
      return 'back to setup'
    default:
      return 'back to providers'
  }
}

export function ConnectFlow({ initialArg = '', onDone }: Props): React.ReactNode {
  const { columns } = useTerminalSize()
  const [catalog, setCatalog] = useState<ModelsDevCatalog | null>(null)
  const [step, setStep] = useState<Step>({ kind: 'loading' })
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [storedKeys, setStoredKeys] = useState<ProviderApiKeys>(() =>
    getStoredProviderApiKeys(),
  )
  const [providerQuery, setProviderQuery] = useState('')
  const [modelQuery, setModelQuery] = useState('')
  const [searchValue, setSearchValue] = useState('')
  const [searchCursorOffset, setSearchCursorOffset] = useState(0)
  const [keyValue, setKeyValue] = useState('')
  const [keyCursorOffset, setKeyCursorOffset] = useState(0)
  const [keyError, setKeyError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [credentialWarning, setCredentialWarning] = useState<
    string | undefined
  >()
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)

  useEffect(() => {
    let cancelled = false
    setStep({ kind: 'loading' })
    getModelsCatalog()
      .then(nextCatalog => {
        if (cancelled) return
        setCatalog(nextCatalog)
        const initial = initialArg
          ? matchingProvider(nextCatalog, initialArg)
          : undefined
        if (initialArg && !initial) {
          setNotice(
            `No provider matches “${initialArg}”. Pick one from the list.`,
          )
        }
        setStep(
          initial
            ? entryForProvider(initial, storedKeys)
            : { kind: 'providers' },
        )
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setStep({
          kind: 'load-error',
          message: error instanceof Error ? error.message : String(error),
        })
      })
    return () => {
      cancelled = true
    }
    // Only reload when the user asks to retry; saved keys are read at mount.
  }, [loadAttempt])

  const allProviders = useMemo(() => {
    if (!catalog) return []
    const ordered = orderedProviders(catalog)
    const currentId = process.env.FANG_PROVIDER?.toLowerCase()
    if (!currentId) return ordered
    const index = ordered.findIndex(
      provider => provider.id.toLowerCase() === currentId,
    )
    if (index <= 0) return ordered
    return [
      ordered[index]!,
      ...ordered.slice(0, index),
      ...ordered.slice(index + 1),
    ]
  }, [catalog])

  const filteredProviders = useMemo(() => {
    if (!providerQuery) return allProviders
    return allProviders.filter(
      provider =>
        provider.id.toLowerCase().includes(providerQuery) ||
        (provider.name ?? '').toLowerCase().includes(providerQuery),
    )
  }, [allProviders, providerQuery])

  const activeProvider = catalog ? providerForStep(catalog, step) : undefined

  const providerModels = useMemo(() => {
    if (!activeProvider) return []
    const models = Object.values(activeProvider.models)
    const filtered = modelQuery
      ? models.filter(
          model =>
            model.id.toLowerCase().includes(modelQuery) ||
            (model.name ?? '').toLowerCase().includes(modelQuery),
        )
      : models
    const currentProviderId = process.env.FANG_PROVIDER?.toLowerCase()
    const currentModelId = process.env.FANG_MODEL
    return filtered.sort((a, b) => {
      if (currentProviderId === activeProvider.id.toLowerCase()) {
        const aCurrent = a.id === currentModelId
        const bCurrent = b.id === currentModelId
        if (aCurrent !== bCurrent) return aCurrent ? -1 : 1
      }
      return (a.name ?? a.id).localeCompare(b.name ?? b.id)
    })
  }, [activeProvider, modelQuery])

  const isTextField =
    step.kind === 'key' ||
    step.kind === 'search-providers' ||
    step.kind === 'search-models'

  function openProvider(providerId: string): void {
    if (!catalog) return
    const provider = catalog[providerId]
    if (!provider) return
    setNotice(undefined)
    setConfirmDisconnect(false)
    setCredentialWarning(undefined)
    setStep(entryForProvider(provider, storedKeys))
  }

  function startProviderSearch(): void {
    setSearchValue(providerQuery)
    setSearchCursorOffset(providerQuery.length)
    setNotice(undefined)
    setStep({ kind: 'search-providers' })
  }

  function startModelSearch(
    providerId: string,
    backTo: BackTarget,
  ): void {
    setSearchValue(modelQuery)
    setSearchCursorOffset(modelQuery.length)
    setNotice(undefined)
    setStep({ kind: 'search-models', providerId, backTo })
  }

  function startKey(
    providerId: string,
    backTo: 'providers' | 'manage',
  ): void {
    setKeyValue('')
    setKeyCursorOffset(0)
    setKeyError(undefined)
    setNotice(undefined)
    setCredentialWarning(undefined)
    setStep({ kind: 'key', providerId, backTo })
  }

  function startModels(providerId: string, backTo: BackTarget): void {
    setModelQuery('')
    setStep({ kind: 'models', providerId, backTo })
  }

  function goBackFromModels(
    current: Extract<Step, { kind: 'models' | 'search-models' }>,
  ): void {
    if (current.backTo === 'manage') {
      setStep({ kind: 'manage', providerId: current.providerId })
    } else if (current.backTo === 'external') {
      setStep({ kind: 'external', providerId: current.providerId })
    } else {
      setStep({ kind: 'providers' })
    }
  }

  function handleCancel(): void {
    switch (step.kind) {
      case 'providers':
      case 'loading':
      case 'load-error':
        onDone()
        break
      case 'search-providers':
        setStep({ kind: 'providers' })
        break
      case 'manage':
      case 'external':
        setStep({ kind: 'providers' })
        break
      case 'key':
        setStep(
          step.backTo === 'manage'
            ? { kind: 'manage', providerId: step.providerId }
            : { kind: 'providers' },
        )
        break
      case 'models':
        goBackFromModels(step)
        break
      case 'search-models':
        setStep({
          kind: 'models',
          providerId: step.providerId,
          backTo: step.backTo,
        })
        break
    }
  }

  useKeybinding('confirm:no', handleCancel, {
    // Settings maps only Escape to confirm:no, so letters/n can be typed.
    context: 'Settings',
    isActive: isTextField,
  })

  function submitSearch(value: string): void {
    const query = value.trim().toLowerCase()
    if (step.kind === 'search-providers') {
      setProviderQuery(query)
      setStep({ kind: 'providers' })
      return
    }
    if (step.kind === 'search-models') {
      setModelQuery(query)
      setStep({
        kind: 'models',
        providerId: step.providerId,
        backTo: step.backTo,
      })
    }
  }

  function submitKey(value: string): void {
    if (step.kind !== 'key' || !catalog) return
    const provider = catalog[step.providerId]
    if (!provider) return
    const apiKey = value.trim()
    if (!apiKey) {
      setKeyError('API key cannot be empty. Paste a key, or press Esc to go back.')
      return
    }
    const result = setStoredProviderApiKey(provider.id, apiKey)
    if (!result.success) {
      setKeyError('Could not save the API key to secure storage.')
      return
    }
    setStoredKeys(getStoredProviderApiKeys())
    setKeyError(undefined)
    setKeyValue('')
    setKeyCursorOffset(0)
    setCredentialWarning(result.warning)
    setNotice(
      result.warning
        ? `${result.warning} API key saved for ${providerName(provider)}.`
        : `API key saved for ${providerName(provider)}.`,
    )
    setStep({ kind: 'models', providerId: provider.id, backTo: 'manage' })
  }

  function handleManage(value: string): void {
    if (step.kind !== 'manage') return
    const provider = catalog?.[step.providerId]
    if (!provider) return
    if (value !== 'remove') setConfirmDisconnect(false)
    switch (value) {
      case 'use':
        setNotice(undefined)
        startModels(provider.id, 'manage')
        break
      case 'key':
        startKey(provider.id, 'manage')
        break
      case 'remove': {
        if (!confirmDisconnect) {
          setConfirmDisconnect(true)
          return
        }
        if (!removeStoredProviderApiKey(provider.id)) {
          setNotice('Could not remove the stored API key.')
          setConfirmDisconnect(false)
          return
        }
        const nextKeys = getStoredProviderApiKeys()
        setStoredKeys(nextKeys)
        setCredentialWarning(undefined)
        setConfirmDisconnect(false)
        const stillConnected =
          Boolean(nextKeys[provider.id.toLowerCase()]) ||
          Boolean(process.env.FANG_API_KEY) ||
          presentEnvVars(provider).length > 0
        setNotice(`Removed the stored API key for ${providerName(provider)}.`)
        if (!stillConnected) setStep({ kind: 'providers' })
        break
      }
      case 'back':
        setNotice(undefined)
        setStep({ kind: 'providers' })
        break
    }
  }

  function finish(provider: ModelsDevProvider, modelId: string): void {
    setTokenEnvOverrides({
      FANG_PROVIDER: provider.id,
      FANG_MODEL: modelId,
    })
    const model = provider.models[modelId]
    let message = `Connected ${providerName(provider)} · using ${model?.name ?? modelId}`
    const hasStoredKey = Boolean(storedKeyFor(provider, storedKeys))
    const missingEnv = providerEnvVars(provider).filter(
      name => !process.env[name],
    )
    if (
      !process.env.FANG_API_KEY &&
      !hasStoredKey &&
      missingEnv.length > 0
    ) {
      message += `. Set ${missingEnv.join(', ')} before chatting`
    }
    if (credentialWarning) message += ` · ${credentialWarning}`
    onDone(message)
  }

  function renderInputGuide(exitState: ExitState): React.ReactNode {
    if (exitState.pending) {
      return <Text>Press {exitState.keyName} again to exit</Text>
    }
    if (isTextField) {
      return (
        <Byline>
          <KeyboardShortcutHint
            shortcut="Enter"
            action={step.kind === 'key' ? 'save key' : 'apply filter'}
          />
          <ConfigurableShortcutHint
            action="confirm:no"
            context="Confirmation"
            fallback="Esc"
            description="go back"
          />
        </Byline>
      )
    }
    if (step.kind === 'providers' || step.kind === 'load-error') {
      return (
        <Byline>
          <KeyboardShortcutHint shortcut="Enter" action="select" />
          <ConfigurableShortcutHint
            action="confirm:no"
            context="Confirmation"
            fallback="Esc"
            description="cancel"
          />
        </Byline>
      )
    }
    return (
      <Byline>
        <KeyboardShortcutHint shortcut="Enter" action="select" />
        <ConfigurableShortcutHint
          action="confirm:no"
          context="Confirmation"
          fallback="Esc"
          description="go back"
        />
      </Byline>
    )
  }

  function renderProviders(): React.ReactNode {
    const currentProviderId = process.env.FANG_PROVIDER?.toLowerCase()
    const options: OptionWithDescription<string>[] = [
      {
        label: (
          <Text>
            Search providers…
            {providerQuery ? (
              <Text dimColor> · filter: “{providerQuery}”</Text>
            ) : null}
          </Text>
        ),
        value: '__search',
      },
      ...filteredProviders.map(provider => {
        const marker = providerMarker(provider, storedKeys)
        const isCurrent = provider.id.toLowerCase() === currentProviderId
        return {
          label: (
            <Text>
              {marker ? <Text color="success">✓ </Text> : <Text>  </Text>}
              {providerName(provider)}{' '}
              <Text dimColor>({provider.id})</Text>
              {isCurrent ? <Text color="success"> · current</Text> : null}
              {marker ? <Text dimColor> · {marker}</Text> : null}
            </Text>
          ),
          value: provider.id,
        }
      }),
    ]
    if (filteredProviders.length === 0) {
      options.push({
        label: <Text dimColor>No providers match “{providerQuery}”.</Text>,
        value: '__none',
        disabled: true,
      })
    }
    return (
      <Select
        visibleOptionCount={PROVIDER_VIEWPORT}
        options={options}
        defaultFocusValue={
          currentProviderId &&
          filteredProviders.some(
            provider => provider.id.toLowerCase() === currentProviderId,
          )
            ? currentProviderId
            : '__search'
        }
        onChange={(value: string) => {
          if (value === '__search') {
            startProviderSearch()
            return
          }
          if (value === '__none') return
          openProvider(value)
        }}
      />
    )
  }

  function renderManage(provider: ModelsDevProvider): React.ReactNode {
    const envVars = providerEnvVars(provider)
    const hasStoredKey = Boolean(storedKeyFor(provider, storedKeys))
    const hasDetectedEnv = presentEnvVars(provider).length > 0
    const options: OptionWithDescription<string>[] = [
      {
        label: (
          <Text>
            Use this provider <Text dimColor>· choose a model</Text>
          </Text>
        ),
        value: 'use',
      },
    ]
    if (hasStoredKey || envVars.length <= 1) {
      options.push({
        label: (
          <Text>{hasStoredKey ? 'Change stored API key' : 'Save API key'}</Text>
        ),
        value: 'key',
      })
    }
    if (hasStoredKey) {
      options.push({
        label: (
          <Text color={confirmDisconnect ? 'warning' : 'error'}>
            {confirmDisconnect
              ? 'Press Enter again to remove the stored key'
              : 'Remove stored API key'}
          </Text>
        ),
        value: 'remove',
      })
    }
    options.push({
      label: <Text dimColor>← back to providers</Text>,
      value: 'back',
    })

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold>
            {providerName(provider)}{' '}
            <Text dimColor>({provider.id})</Text>
          </Text>
          {process.env.FANG_API_KEY ? (
            <Text color="warning">
              FANG_API_KEY is set and overrides stored and environment keys.
            </Text>
          ) : null}
          {hasStoredKey ? (
            <Text color="success">✓ API key saved in secure storage</Text>
          ) : null}
          {envVars.length > 0 ? (
            <Box flexDirection="column">
              <Text dimColor>Environment variables:</Text>
              {envVars.map(name => (
                <Text
                  key={name}
                  color={process.env[name] ? 'success' : undefined}
                  dimColor={!process.env[name]}
                >
                  {process.env[name] ? '✓' : '·'} {name}
                </Text>
              ))}
            </Box>
          ) : null}
          {!hasStoredKey &&
          !process.env.FANG_API_KEY &&
          !hasDetectedEnv ? (
            <Text color="warning">
              No credentials detected for this provider.
            </Text>
          ) : null}
          {provider.api ? (
            <Text dimColor>API: {provider.api}</Text>
          ) : null}
        </Box>
        <Select
          options={options}
          defaultFocusValue="use"
          onChange={handleManage}
          onFocus={(value: string) => {
            if (value !== 'remove') setConfirmDisconnect(false)
          }}
        />
      </Box>
    )
  }

  function renderKey(provider: ModelsDevProvider): React.ReactNode {
    const envVar = providerEnvVars(provider)[0]
    return (
      <Box flexDirection="column" gap={1}>
        <Text>
          Paste your {providerName(provider)} API key. It is stored in secure
          storage.
        </Text>
        {envVar ? (
          <Text dimColor>
            {envVar} is also checked; the saved key takes precedence.
          </Text>
        ) : null}
        {process.env.FANG_API_KEY ? (
          <Text color="warning">
            FANG_API_KEY is set and will override this saved key.
          </Text>
        ) : null}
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
            placeholder="Paste key…"
            columns={Math.max(20, columns - 16)}
            cursorOffset={keyCursorOffset}
            onChangeCursorOffset={setKeyCursorOffset}
          />
        </Box>
      </Box>
    )
  }

  function renderExternal(provider: ModelsDevProvider): React.ReactNode {
    const envVars = providerEnvVars(provider)
    const missing = envVars.filter(name => !process.env[name])
    const options: OptionWithDescription<string>[] = [
      {
        label: (
          <Text>
            Continue to model selection
            {missing.length > 0 ? (
              <Text dimColor> · configure vars before chatting</Text>
            ) : null}
          </Text>
        ),
        value: 'continue',
      },
      {
        label: <Text dimColor>← back to providers</Text>,
        value: 'back',
      },
    ]
    return (
      <Box flexDirection="column" gap={1}>
        <Text>
          {providerName(provider)} uses environment variables. Export these
          before chatting; Fang reads them for every request:
        </Text>
        <Box flexDirection="column">
          {envVars.map(name => (
            <Text
              key={name}
              color={process.env[name] ? 'success' : undefined}
              dimColor={!process.env[name]}
            >
              {process.env[name] ? '✓' : '·'} {name}
            </Text>
          ))}
        </Box>
        {missing.length === 0 ? (
          <Text color="success">✓ All listed variables are set.</Text>
        ) : (
          <Text dimColor>
            Not set: {missing.join(', ')}. Some providers accept alternative
            credentials.
          </Text>
        )}
        {provider.doc ? <Text dimColor>Docs: {provider.doc}</Text> : null}
        <Select
          options={options}
          defaultFocusValue="continue"
          onChange={(value: string) => {
            if (value === 'continue') {
              startModels(provider.id, 'external')
            } else if (value === 'back') {
              setStep({ kind: 'providers' })
            }
          }}
        />
      </Box>
    )
  }

  function renderModels(
    provider: ModelsDevProvider,
    current: Extract<Step, { kind: 'models' }>,
  ): React.ReactNode {
    const hasStoredKey = Boolean(storedKeyFor(provider, storedKeys))
    const currentProviderId = process.env.FANG_PROVIDER?.toLowerCase()
    const currentModelId = process.env.FANG_MODEL
    const options: OptionWithDescription<string>[] = [
      {
        label: (
          <Text>
            Search models…
            {modelQuery ? (
              <Text dimColor> · filter: “{modelQuery}”</Text>
            ) : null}
          </Text>
        ),
        value: '__search',
      },
      ...providerModels.map(model => ({
        label: (
          <Text>
            {model.name ?? model.id}
            {model.limit?.context ? (
              <Text dimColor>
                {' '}
                · {Math.round(model.limit.context / 1000)}k ctx
              </Text>
            ) : null}
            {currentProviderId === provider.id.toLowerCase() &&
            currentModelId === model.id ? (
              <Text color="success"> · current</Text>
            ) : null}
          </Text>
        ),
        value: model.id,
      })),
    ]
    if (providerModels.length === 0) {
      options.push({
        label: <Text dimColor>No models match “{modelQuery}”.</Text>,
        value: '__none',
        disabled: true,
      })
    }
    options.push({
      label: <Text dimColor>← {backLabel(current)}</Text>,
      value: '__back',
    })

    const missing = providerEnvVars(provider).filter(
      name => !process.env[name],
    )

    return (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>
          {providerModels.length} model
          {providerModels.length === 1 ? '' : 's'}
          {hasStoredKey
            ? ' · key saved'
            : process.env.FANG_API_KEY
              ? ' · FANG_API_KEY'
              : presentEnvVars(provider).length > 0
                ? ` · env: ${presentEnvVars(provider).join(', ')}`
                : ' · no credentials detected'}
        </Text>
        {!hasStoredKey &&
        !process.env.FANG_API_KEY &&
        missing.length > 0 ? (
          <Text dimColor>Not set: {missing.join(', ')}</Text>
        ) : null}
        <Select
          visibleOptionCount={MODEL_VIEWPORT}
          options={options}
          defaultFocusValue={
            currentProviderId === provider.id.toLowerCase() &&
            currentModelId &&
            providerModels.some(model => model.id === currentModelId)
              ? currentModelId
              : undefined
          }
          onChange={(value: string) => {
            if (value === '__search') {
              startModelSearch(provider.id, current.backTo)
              return
            }
            if (value === '__back') {
              goBackFromModels(current)
              return
            }
            if (value === '__none') return
            finish(provider, value)
          }}
        />
      </Box>
    )
  }

  function renderSearch(): React.ReactNode {
    const searchingModels = step.kind === 'search-models'
    const targetName = searchingModels
      ? activeProvider
        ? `${providerName(activeProvider)} models`
        : 'models'
      : 'providers'
    return (
      <Box flexDirection="column" gap={1}>
        <Text>
          Search or filter {targetName} by name or id. Leave empty to clear the
          filter.
        </Text>
        <Box flexDirection="row" gap={1}>
          <Text>&gt;</Text>
          <TextInput
            value={searchValue}
            onChange={setSearchValue}
            onSubmit={submitSearch}
            focus={true}
            showCursor={true}
            placeholder={
              searchingModels ? 'e.g. gpt, sonnet, 4o' : 'e.g. openai, google'
            }
            columns={Math.max(20, columns - 6)}
            cursorOffset={searchCursorOffset}
            onChangeCursorOffset={setSearchCursorOffset}
          />
        </Box>
      </Box>
    )
  }

  function renderBody(): React.ReactNode {
    switch (step.kind) {
      case 'loading':
        return (
          <Box>
            <Spinner />
            <Text>Loading providers from models.dev…</Text>
          </Box>
        )
      case 'load-error':
        return (
          <Box flexDirection="column" gap={1}>
            <Text color="error">
              Could not load the models.dev catalog: {step.message}
            </Text>
            <Text dimColor>
              Check your network connection, then try again.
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
            />
          </Box>
        )
      case 'providers':
        return renderProviders()
      case 'search-providers':
      case 'search-models':
        return renderSearch()
      case 'manage':
        return activeProvider ? renderManage(activeProvider) : null
      case 'key':
        return activeProvider ? renderKey(activeProvider) : null
      case 'external':
        return activeProvider ? renderExternal(activeProvider) : null
      case 'models':
        return activeProvider ? renderModels(activeProvider, step) : null
    }
  }

  const subtitle =
    step.kind === 'providers'
      ? providerQuery
        ? `Filter “${providerQuery}” · ${filteredProviders.length} match${
            filteredProviders.length === 1 ? '' : 'es'
          }`
        : `${allProviders.length} providers from models.dev · featured first`
      : step.kind === 'search-providers'
        ? 'Search or filter providers'
        : step.kind === 'manage' && activeProvider
          ? `${providerName(activeProvider)} · manage connection`
          : step.kind === 'key' && activeProvider
            ? `${providerName(activeProvider)} · API key`
            : step.kind === 'external' && activeProvider
              ? `${providerName(activeProvider)} · environment setup`
              : step.kind === 'models' && activeProvider
                ? `${providerName(activeProvider)} · choose a model`
                : step.kind === 'search-models' && activeProvider
                  ? `${providerName(activeProvider)} · search models`
                  : step.kind === 'loading'
                    ? 'Loading providers from models.dev…'
                    : step.kind === 'load-error'
                      ? 'Provider catalog unavailable'
                      : undefined

  return (
    <Dialog
      title="Connect a provider"
      subtitle={subtitle}
      onCancel={handleCancel}
      isCancelActive={!isTextField}
      inputGuide={renderInputGuide}
    >
      {notice ? <Text color="warning">{notice}</Text> : null}
      {renderBody()}
    </Dialog>
  )
}

export const call: LocalJSXCommandCall = async (onDone, _context, args) => {
  return <ConnectFlow initialArg={args.trim()} onDone={onDone} />
}
