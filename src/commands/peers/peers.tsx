import * as React from 'react'
import { useEffect, useState } from 'react'
import { Select } from '../../components/CustomSelect/select.js'
import { Byline } from '../../components/design-system/Byline.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { KeyboardShortcutHint } from '../../components/design-system/KeyboardShortcutHint.js'
import TextInput from '../../components/TextInput.js'
import { Box, Text } from '../../ink.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import { errorMessage } from '../../utils/errors.js'
import {
  listAllLiveSessions,
  sendToUdsSocket,
  type LiveSession,
} from '../../utils/udsClient.js'

type Props = {
  onDone: LocalJSXCommandOnDone
}

/** /peers - pick another live session and message it over its UDS inbox. */
export function PeersDialog({ onDone }: Props): React.ReactNode {
  const [peers, setPeers] = useState<LiveSession[] | null>(null)
  const [target, setTarget] = useState<LiveSession | null>(null)
  const [message, setMessage] = useState('')
  const [cursorOffset, setCursorOffset] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)

  useEffect(() => {
    void listAllLiveSessions()
      .then(all =>
        setPeers(
          all.filter(
            session =>
              session.pid !== process.pid &&
              typeof session.messagingSocketPath === 'string',
          ),
        ),
      )
      .catch(e => {
        setPeers([])
        setError(errorMessage(e))
      })
  }, [])

  const send = async (): Promise<void> => {
    if (!target?.messagingSocketPath || !message.trim()) return
    try {
      await sendToUdsSocket(target.messagingSocketPath, message.trim())
      setSentTo(target.name ?? target.sessionId ?? `pid ${target.pid}`)
      setTarget(null)
      setMessage('')
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  if (sentTo) {
    return (
      <Dialog
        title="Message sent"
        onCancel={() => onDone()}
        color="background"
      >
        <Text>Delivered to {sentTo}.</Text>
        <Text dimColor>Press Esc or Enter to close.</Text>
      </Dialog>
    )
  }

  if (target) {
    return (
      <Dialog
        title={`Message ${target.name ?? target.sessionId ?? `pid ${target.pid}`}`}
        onCancel={() => setTarget(null)}
        color="background"
        inputGuide={() => (
          <Byline>
            <KeyboardShortcutHint shortcut="Enter" action="send" />
            <KeyboardShortcutHint shortcut="Esc" action="back" />
          </Byline>
        )}
      >
        <Box flexDirection="column" gap={1}>
          <TextInput
            value={message}
            onChange={setMessage}
            onSubmit={() => void send()}
            cursorOffset={cursorOffset}
            onChangeCursorOffset={setCursorOffset}
            focus
            showCursor
            placeholder="Type a message…"
            columns={60}
          />
          {error && <Text color="error">{error}</Text>}
        </Box>
      </Dialog>
    )
  }

  if (peers === null) {
    return (
      <Dialog title="Peers" onCancel={() => onDone()} color="background">
        <Text>Looking for other sessions…</Text>
      </Dialog>
    )
  }

  if (peers.length === 0) {
    return (
      <Dialog title="Peers" onCancel={() => onDone()} color="background">
        <Box flexDirection="column" gap={1}>
          <Text>No other sessions found.</Text>
          <Text dimColor>Start another Fang session to message it.</Text>
          {error && <Text color="error">{error}</Text>}
        </Box>
      </Dialog>
    )
  }

  return (
    <Dialog
      title="Peers"
      subtitle={<Text dimColor>{peers.length} other session(s)</Text>}
      onCancel={() => onDone()}
      color="background"
    >
      <Select
        options={peers.map(peer => ({
          label: peer.name ?? peer.sessionId ?? `pid ${peer.pid}`,
          value: String(peer.pid),
          description: peer.kind ?? peer.cwd,
        }))}
        onChange={value => {
          const peer = peers.find(p => String(p.pid) === value)
          if (peer) setTarget(peer)
        }}
        onCancel={() => onDone()}
      />
    </Dialog>
  )
}

export async function call(
  onDone: LocalJSXCommandOnDone,
): Promise<React.ReactNode> {
  return <PeersDialog onDone={onDone} />
}
