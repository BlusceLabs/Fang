import * as React from 'react'
import { Box, Text } from '../ink.js'
import { Select } from './CustomSelect/select.js'
import { Dialog } from './design-system/Dialog.js'
import { Byline } from './design-system/Byline.js'
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js'

/** Choice made in the launch dialog. */
export type UltraplanLaunchChoice = 'launch' | 'cancel'

export type UltraplanLaunchOptions = {
  /** True when the caller disconnected Remote Control before launching. */
  disconnectedBridge?: boolean
}

type Props = {
  onChoice: (
    choice: UltraplanLaunchChoice,
    options?: UltraplanLaunchOptions,
  ) => void
}

/**
 * Confirmation shown before a detected "ultraplan" prompt is sent to a
 * remote planning session.
 */
export function UltraplanLaunchDialog({ onChoice }: Props): React.ReactNode {
  return (
    <Dialog
      title="Launch Ultraplan?"
      subtitle={
        <Text dimColor>
          Advanced multi-agent plan mode, running in Fang on the web.
        </Text>
      }
      onCancel={() => onChoice('cancel')}
      color="background"
      inputGuide={() => (
        <Byline>
          <KeyboardShortcutHint shortcut="↑↓" action="navigate" />
          <KeyboardShortcutHint shortcut="Enter" action="select" />
          <KeyboardShortcutHint shortcut="Esc" action="cancel" />
        </Byline>
      )}
    >
      <Box flexDirection="column" gap={1}>
        <Text>
          The terminal stays free while the remote session plans. When the
          plan is ready you can execute it in the web session or bring it back
          here.
        </Text>
        <Select
          options={[
            { label: 'Launch ultraplan', value: 'launch' as const },
            { label: 'Cancel', value: 'cancel' as const },
          ]}
          onChange={choice => onChoice(choice)}
          onCancel={() => onChoice('cancel')}
        />
      </Box>
    </Dialog>
  )
}
