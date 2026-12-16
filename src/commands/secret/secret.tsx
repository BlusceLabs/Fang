import * as React from 'react'
import { getIsNonInteractiveSession } from '../../bootstrap/state.js'
import { useTerminalSize } from '../../hooks/useTerminalSize.js'
import { Box, Text, useInput } from '../../ink.js'
import {
  getSecretsFilePath,
  hasSecret,
  listSecretSummaries,
  removeSecret,
  setSecret,
  validateSecretName,
  validateSecretValue,
  type SecretScope,
  type SecretSummary,
} from '../../services/secrets/index.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import { Select } from '../../components/CustomSelect/select.js'
import TextInput from '../../components/TextInput.js'
import {
  formatSecretList,
  parseSecretArgs,
  planRemoveSecret,
  SECRET_USAGE,
} from './format.js'

type SecretCommandDone = LocalJSXCommandOnDone

type SecretValuePromptProps = {
  name: string
  scope: SecretScope
  existing: SecretSummary | null
  onDone: SecretCommandDone
}

/**
 * Masked value entry for `/secret set`. The value lives only in this
 * component's state and the local store; it is never echoed to the
 * conversation, the model, or the transcript.
 */
function SecretValuePrompt({
  name,
  scope,
  existing,
  onDone,
}: SecretValuePromptProps): React.ReactNode {
  const [value, setValue] = React.useState('')
  const [cursorOffset, setCursorOffset] = React.useState(0)
  const [error, setError] = React.useState<string | null>(null)
  const [saving, setSaving] = React.useState(false)
  const savingRef = React.useRef(false)
  const { columns: terminalColumns } = useTerminalSize()
  const inputWidth = Math.max(20, Math.min(48, terminalColumns - 24))

  useInput((_char, key) => {
    if (key.escape && !savingRef.current) onDone('Cancelled.')
  })

  const submit = async (raw: string): Promise<void> => {
    if (savingRef.current) return
    if (raw.trim().length === 0) {
      if (existing) {
        onDone(`${name} is already configured (${existing.scope} scope); nothing changed.`)
        return
      }
      setError('Enter a value, or press Esc to cancel')
      return
    }
    const invalid = validateSecretValue(raw)
    if (invalid) {
      setError(invalid)
      return
    }
    savingRef.current = true
    setSaving(true)
    setError(null)
    try {
      await setSecret({ name, value: raw, scope })
      onDone(
        `${name} saved (${scope} scope). New shell commands receive it; restart connected MCP/LSP servers to pick it up.`,
      )
    } catch (saveError) {
      savingRef.current = false
      setSaving(false)
      setError(
        saveError instanceof Error ? saveError.message : String(saveError),
      )
    }
  }

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="permission"
      paddingX={1}
      marginTop={1}
    >
      <Text bold>Store {name}</Text>
      <Text dimColor>
        Target: {scope === 'global' ? 'all projects' : 'this project'} · stored
        on this machine only
      </Text>
      {existing ? (
        <Text dimColor>
          Already configured ({existing.scope} scope). Leave the field empty and
          press Enter to keep it.
        </Text>
      ) : null}
      <Box flexDirection="row" gap={1} marginTop={1}>
        <Text>{name} &gt;</Text>
        <Box width={inputWidth}>
          <TextInput
            value={value}
            onChange={next => {
              setValue(next)
              if (error) setError(null)
            }}
            onSubmit={submit}
            focus
            showCursor
            mask="*"
            multiline={false}
            placeholder="Secret value"
            columns={inputWidth}
            cursorOffset={cursorOffset}
            onChangeCursorOffset={setCursorOffset}
          />
        </Box>
      </Box>
      {error ? <Text color="error">{error}</Text> : null}
      <Text dimColor>
        {saving ? 'Saving…' : 'Enter to save · Esc to cancel'}
      </Text>
    </Box>
  )
}

type SecretRemoveConfirmProps = {
  name: string
  scope: SecretScope
  onDone: SecretCommandDone
}

function SecretRemoveConfirm({
  name,
  scope,
  onDone,
}: SecretRemoveConfirmProps): React.ReactNode {
  const [removing, setRemoving] = React.useState(false)

  const remove = async (): Promise<void> => {
    if (removing) return
    setRemoving(true)
    try {
      const removed = await removeSecret({ name, scope })
      onDone(
        removed
          ? `${name} removed from the ${scope} store. Running processes keep the old environment until restarted.`
          : `No secret named ${name} in the ${scope} store.`,
      )
    } catch (error) {
      setRemoving(false)
      onDone(
        `Could not remove ${name}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="permission"
      paddingX={1}
      marginTop={1}
    >
      <Text>
        Remove <Text bold>{name}</Text> from the {scope} secret store?
      </Text>
      <Box marginTop={1}>
        <Select
          options={[
            { label: 'Yes, remove it', value: 'remove' as const },
            { label: 'No, keep it', value: 'keep' as const },
          ]}
          onChange={value => {
            if (value === 'remove') {
              void remove()
            } else {
              onDone('Cancelled.')
            }
          }}
          onCancel={() => onDone('Cancelled.')}
        />
      </Box>
    </Box>
  )
}

export async function call(
  onDone: LocalJSXCommandOnDone,
  _context: unknown,
  args?: string,
): Promise<React.ReactNode> {
  const parsed = parseSecretArgs(args ?? '')
  if (!parsed.ok) {
    onDone(`${parsed.error}\n\n${SECRET_USAGE}`, { display: 'system' })
    return null
  }

  // The value can only be typed into the masked prompt; there is nowhere to
  // collect it in a headless session.
  if (
    (parsed.action === 'set' || parsed.action === 'remove') &&
    getIsNonInteractiveSession()
  ) {
    onDone(
      'Secrets can only be entered in an interactive Fang session. Set the variable in your environment and restart Fang instead.',
      { display: 'system' },
    )
    return null
  }

  switch (parsed.action) {
    case 'help':
      onDone(SECRET_USAGE, { display: 'system' })
      return null
    case 'path':
      onDone(getSecretsFilePath(), { display: 'system' })
      return null
    case 'list': {
      const summaries = listSecretSummaries()
      const shadowed = new Set(
        summaries
          .filter(
            summary =>
              summary.scope === 'project' && hasSecret(summary.name, 'global'),
          )
          .map(summary => summary.name),
      )
      onDone(
        formatSecretList(
          summaries,
          getSecretsFilePath(),
          Date.now(),
          shadowed,
        ),
        { display: 'system' },
      )
      return null
    }
    case 'set': {
      const name = parsed.name
      const nameError = validateSecretName(name)
      if (nameError) {
        onDone(nameError, { display: 'system' })
        return null
      }
      const scope: SecretScope = parsed.global ? 'global' : 'project'
      const existing =
        listSecretSummaries().find(summary => summary.name === name) ?? null
      return (
        <SecretValuePrompt
          name={name}
          scope={scope}
          existing={existing}
          onDone={onDone}
        />
      )
    }
    case 'remove': {
      const name = parsed.name
      const nameError = validateSecretName(name)
      if (nameError) {
        onDone(nameError, { display: 'system' })
        return null
      }
      const plan = planRemoveSecret(
        name,
        parsed.global,
        listSecretSummaries(),
        hasSecret(name, 'global'),
      )
      if (plan.kind === 'missing') {
        onDone(plan.message, { display: 'system' })
        return null
      }
      return (
        <SecretRemoveConfirm
          name={name}
          scope={plan.scope}
          onDone={onDone}
        />
      )
    }
  }
}
