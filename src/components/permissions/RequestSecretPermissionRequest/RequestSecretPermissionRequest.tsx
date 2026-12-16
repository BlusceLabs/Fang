import * as React from 'react'
import { useTerminalSize } from '../../../hooks/useTerminalSize.js'
import { Box, Text, useInput } from '../../../ink.js'
import {
  listSecretSummaries,
  setSecret,
  validateSecretValue,
  type SecretScope,
} from '../../../services/secrets/index.js'
import TextInput from '../../TextInput.js'
import { PermissionDialog } from '../PermissionDialog.js'
import type { PermissionRequestProps } from '../PermissionRequest.js'

type RequestSecretInput = {
  name: string
  reason?: string
  scope?: SecretScope
}

/**
 * Write-only secret prompt. The user types the value into a masked field;
 * it is stored locally and never becomes part of the conversation. The tool
 * itself only reports whether the store now contains the name.
 */
export function RequestSecretPermissionRequest({
  toolUseConfirm,
  onDone,
  onReject,
  workerBadge,
}: PermissionRequestProps): React.ReactNode {
  const input = toolUseConfirm.input as RequestSecretInput
  const scope: SecretScope = input.scope ?? 'project'
  const [value, setValue] = React.useState('')
  const [cursorOffset, setCursorOffset] = React.useState(0)
  const [error, setError] = React.useState<string | null>(null)
  const [saving, setSaving] = React.useState(false)
  const submittingRef = React.useRef(false)
  const { columns: terminalColumns } = useTerminalSize()
  const inputWidth = Math.max(20, Math.min(48, terminalColumns - 24))
  const existing = React.useMemo(
    () =>
      listSecretSummaries().find(summary => summary.name === input.name) ??
      null,
    [input.name],
  )

  const accept = React.useCallback(() => {
    onDone()
    toolUseConfirm.onAllow(toolUseConfirm.input, [])
  }, [onDone, toolUseConfirm])

  const cancel = React.useCallback(() => {
    if (saving) return
    onDone()
    onReject()
    toolUseConfirm.onReject()
  }, [onDone, onReject, saving, toolUseConfirm])

  // Dialog cancel is disabled so plain typing (e.g. the letter "n") reaches
  // the field; Esc is handled here instead.
  useInput((_char, key) => {
    if (key.escape) cancel()
  })

  const submit = async (raw: string): Promise<void> => {
    if (submittingRef.current) return
    if (raw.trim().length === 0) {
      // Enter on an empty field keeps an existing secret untouched instead of
      // overwriting it with nothing.
      if (existing) {
        accept()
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
    submittingRef.current = true
    setSaving(true)
    setError(null)
    try {
      const summary = await setSecret({ name: input.name, value: raw, scope })
      onDone()
      toolUseConfirm.onAllow(
        { ...toolUseConfirm.input, name: summary.name },
        [],
      )
    } catch (saveError) {
      submittingRef.current = false
      setSaving(false)
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    }
  }

  return (
    <PermissionDialog
      color="permission"
      title={`Provide ${input.name}?`}
      workerBadge={workerBadge}
    >
      <Box flexDirection="column" marginTop={1} paddingX={1} gap={1}>
        {input.reason ? <Text>{input.reason}</Text> : null}
        <Text dimColor>
          Stored locally for{' '}
          {scope === 'project' ? 'this project' : 'all projects'} and injected
          into shell commands. The value is never sent to the model.
        </Text>
        {existing ? (
          <Text dimColor>
            Already configured ({existing.scope} scope). Press Enter to keep it,
            or type a new value to replace it.
          </Text>
        ) : null}
        <Box flexDirection="row" gap={1}>
          <Text>{input.name} &gt;</Text>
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
              placeholder="Paste the secret value"
              columns={inputWidth}
              cursorOffset={cursorOffset}
              onChangeCursorOffset={setCursorOffset}
            />
          </Box>
        </Box>
        {error ? <Text color="error">{error}</Text> : null}
        <Text dimColor>
          {saving
            ? 'Saving…'
            : existing
              ? 'Enter to keep · type to replace · Esc to cancel'
              : 'Enter to save · Esc to cancel'}
        </Text>
      </Box>
    </PermissionDialog>
  )
}
