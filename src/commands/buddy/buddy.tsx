import * as React from 'react'
import { useState } from 'react'
import { companionUserId, getCompanion, roll } from '../../buddy/companion.js'
import {
  RARITY_COLORS,
  RARITY_STARS,
  STAT_NAMES,
  type StoredCompanion,
} from '../../buddy/types.js'
import { Byline } from '../../components/design-system/Byline.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { KeyboardShortcutHint } from '../../components/design-system/KeyboardShortcutHint.js'
import type { KeyboardEvent } from '../../ink/events/keyboard-event.js'
import { Box, Text } from '../../ink.js'
import { useSetAppState } from '../../state/AppState.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import { getGlobalConfig, saveGlobalConfig } from '../../utils/config.js'

const HATCH_NAMES = [
  'Pip',
  'Momo',
  'Nori',
  'Bean',
  'Tofu',
  'Pepper',
  'Sesame',
  'Mochi',
  'Sprout',
  'Clover',
]

const HATCH_PERSONALITIES = [
  'curious and easily excited by small diffs',
  'calm under pressure, dramatic about semicolons',
  'loyal, sleepy, mildly judgmental of long lines',
  'relentlessly optimistic about failing tests',
  'quietly competitive with other companions',
  'fond of refactors and long comments',
]

/**
 * Hatch a companion when none exists yet. The roll is deterministic per user;
 * the name/personality are picked from small pools by the roll's seed.
 */
function hatchCompanion(): StoredCompanion {
  const { bones, inspirationSeed } = roll(companionUserId())
  const soul: StoredCompanion = {
    name: HATCH_NAMES[inspirationSeed % HATCH_NAMES.length]!,
    personality:
      HATCH_PERSONALITIES[
        Math.floor(inspirationSeed / HATCH_NAMES.length) %
          HATCH_PERSONALITIES.length
      ]!,
    hatchedAt: Date.now(),
  }
  saveGlobalConfig(current => ({ ...current, companion: soul }))
  return soul
}

type Props = {
  onDone: LocalJSXCommandOnDone
}

/** /buddy - show the companion card; p pets, m mutes, Esc closes. */
export function BuddyCard({ onDone }: Props): React.ReactNode {
  const setAppState = useSetAppState()
  const [companion] = useState(() => {
    const existing = getCompanion()
    if (existing) return existing
    hatchCompanion()
    return getCompanion()
  })
  const [muted, setMuted] = useState(getGlobalConfig().companionMuted ?? false)
  const [petted, setPetted] = useState(false)

  if (!companion) {
    return (
      <Dialog title="Companion" onCancel={() => onDone()} color="background">
        <Text>Your companion could not be hatched.</Text>
      </Dialog>
    )
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'p') {
      e.preventDefault()
      setPetted(true)
      setAppState(prev => ({ ...prev, companionPetAt: Date.now() }))
    } else if (e.key === 'm') {
      e.preventDefault()
      const next = !muted
      setMuted(next)
      saveGlobalConfig(current => ({ ...current, companionMuted: next }))
    }
  }

  const color = RARITY_COLORS[companion.rarity]

  return (
    <Box flexDirection="column" tabIndex={0} autoFocus onKeyDown={handleKeyDown}>
      <Dialog
        title={`${companion.name} the ${companion.species}`}
        subtitle={
          <Text color={color}>
            {RARITY_STARS[companion.rarity]} {companion.rarity}
            {companion.shiny ? ' · shiny' : ''}
          </Text>
        }
        onCancel={() => onDone()}
        color="background"
        inputGuide={() => (
          <Byline>
            <KeyboardShortcutHint shortcut="p" action="pet" />
            <KeyboardShortcutHint shortcut="m" action={muted ? 'unmute' : 'mute'} />
            <KeyboardShortcutHint shortcut="Esc" action="close" />
          </Byline>
        )}
      >
        <Box flexDirection="column" gap={1}>
          <Text italic>{companion.personality}</Text>
          <Box flexDirection="column">
            {STAT_NAMES.map(stat => (
              <Text key={stat} dimColor>
                {stat.padEnd(12)} {companion.stats[stat]}
              </Text>
            ))}
          </Box>
          <Text dimColor>
            {petted
              ? '♥ Your companion wiggles happily.'
              : muted
                ? 'Your companion is muted.'
                : 'Your companion looks up at you.'}
          </Text>
        </Box>
      </Dialog>
    </Box>
  )
}

export async function call(
  onDone: LocalJSXCommandOnDone,
): Promise<React.ReactNode> {
  return <BuddyCard onDone={onDone} />
}
