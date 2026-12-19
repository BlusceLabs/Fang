/**
 * Skill discovery prefetch: runs local skill search while the model is
 * streaming so results are ready when the turn's tool results are collected.
 */
import type { ToolUseContext } from '../../Tool.js'
import type { Command } from '../../commands.js'
import type { Message } from '../../types/message.js'
import type { Attachment } from '../../utils/attachments.js'
import { getCwd } from '../../utils/cwd.js'
import { logForDebugging } from '../../utils/debug.js'
import { isSkillSearchEnabled } from './featureCheck.js'
import { searchLocalSkills, type SkillEntry } from './localSearch.js'
import { logRemoteSkillDiscovery } from './telemetry.js'

/** Handle to an in-flight discovery pass. */
export type SkillDiscoveryPrefetch = Promise<Attachment[]>

/** Text of the most recent user message. */
function getLastUserText(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || message.type !== 'user') continue
    const content = message.message.content
    if (typeof content === 'string') return content
    return content
      .map(block => (block.type === 'text' ? block.text : ''))
      .join('\n')
  }
  return ''
}

/** Collect the skill-like commands available in this session. */
async function collectSkillEntries(): Promise<SkillEntry[]> {
  const { getSkillToolCommands } = await import('../../commands.js')
  const commands: Command[] = await getSkillToolCommands(getCwd())
  return commands.map(command => ({
    name: command.name,
    description: command.description ?? '',
  }))
}

/**
 * Search for skills relevant to a piece of user input and return them as a
 * skill_discovery attachment. Never throws.
 */
export async function getTurnZeroSkillDiscovery(
  input: string,
  _messages: Message[],
  _context: ToolUseContext,
): Promise<Attachment[]> {
  if (!isSkillSearchEnabled() || !input.trim()) return []
  try {
    const entries = await collectSkillEntries()
    const results = searchLocalSkills(input, entries)
    logRemoteSkillDiscovery({
      queryLength: input.length,
      discoveredCount: results.length,
      source: 'native',
    })
    if (results.length === 0) return []
    return [
      {
        type: 'skill_discovery',
        skills: results.map(result => ({
          name: result.skill.name,
          description: result.skill.description,
        })),
        signal: { type: 'user-input', query: input.slice(0, 200) },
        source: 'native',
      },
    ]
  } catch (error) {
    logForDebugging(`[skill-search] discovery failed: ${error}`)
    return []
  }
}

/**
 * Kick off discovery for the latest user message. Returns null when there is
 * nothing to search for.
 */
export function startSkillDiscoveryPrefetch(
  _toolUseID: string | null,
  messages: Message[],
  context: ToolUseContext,
): SkillDiscoveryPrefetch | null {
  if (!isSkillSearchEnabled()) return null
  const text = getLastUserText(messages)
  if (!text.trim()) return null
  return getTurnZeroSkillDiscovery(text, messages, context)
}

/**
 * Await a prefetch started earlier. Returns [] on failure so the query loop
 * never breaks because discovery did.
 */
export async function collectSkillDiscoveryPrefetch(
  pending: SkillDiscoveryPrefetch,
): Promise<Attachment[]> {
  try {
    return await pending
  } catch (error) {
    logForDebugging(`[skill-search] prefetch failed: ${error}`)
    return []
  }
}
