import type { TextBlockParam } from '@anthropic-ai/sdk/resources/index.mjs'
import * as React from 'react'
import {
  FORK_BOILERPLATE_TAG,
  FORK_DIRECTIVE_PREFIX,
} from '../../constants/xml.js'
import { Box, Text } from '../../ink.js'

type Props = {
  addMargin: boolean
  param: TextBlockParam
}

/**
 * Extract the directive from a fork child's first message, dropping the
 * boilerplate rules block.
 */
function parseDirective(text: string): string | null {
  const prefixIndex = text.indexOf(FORK_DIRECTIVE_PREFIX)
  if (prefixIndex !== -1) {
    return text.slice(prefixIndex + FORK_DIRECTIVE_PREFIX.length).trim()
  }
  // No directive prefix: strip the boilerplate block and show the rest.
  const open = `<${FORK_BOILERPLATE_TAG}>`
  const close = `</${FORK_BOILERPLATE_TAG}>`
  const start = text.indexOf(open)
  const end = text.indexOf(close)
  if (start === -1) return null
  const rest =
    end === -1
      ? text.slice(start + open.length)
      : text.slice(0, start) + text.slice(end + close.length)
  return rest.trim() || null
}

/** Renders a fork child's boilerplate message as just its directive. */
export function UserForkBoilerplateMessage({
  addMargin,
  param: { text },
}: Props): React.ReactNode {
  const directive = parseDirective(text)
  if (!directive) return null

  return (
    <Box marginTop={addMargin ? 1 : 0}>
      <Text color="suggestion">Fork directive: </Text>
      <Text>{directive}</Text>
    </Box>
  )
}
