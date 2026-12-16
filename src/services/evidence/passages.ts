/**
 * Split a source's markdown into addressable passages.
 *
 * Citations need stable anchors: a passage id plus character offsets into the
 * source content, so a verdict can point at the exact evidence span.
 */
import type { EvidencePassage } from './types.js'

/** Merge paragraphs up to this size so tiny snippets are still citable. */
const MAX_PASSAGE_CHARS = 1200
/** Drop fragments that carry no usable evidence. */
const MIN_PASSAGE_CHARS = 40

export function splitIntoPassages(
  sourceId: string,
  content: string,
): EvidencePassage[] {
  const passages: EvidencePassage[] = []
  const blocks = content.split(/\n{2,}/)
  let searchFrom = 0
  let buffer = ''
  let bufferStart = 0
  let index = 0

  const flush = (): void => {
    const text = buffer.trim()
    if (text.length >= MIN_PASSAGE_CHARS) {
      passages.push({
        id: `${sourceId}:p${index++}`,
        sourceId,
        text,
        start: bufferStart,
        end: bufferStart + buffer.length,
      })
    }
    buffer = ''
  }

  for (const block of blocks) {
    if (!block.trim()) continue
    // Blocks are sequential, so searching forward finds this occurrence.
    const blockStart = content.indexOf(block, searchFrom)
    searchFrom = (blockStart === -1 ? searchFrom : blockStart) + block.length
    const start = blockStart === -1 ? searchFrom : blockStart

    if (buffer && buffer.length + block.length > MAX_PASSAGE_CHARS) {
      flush()
    }
    if (!buffer) bufferStart = start
    buffer += (buffer ? '\n\n' : '') + block
    if (buffer.length >= MAX_PASSAGE_CHARS) flush()
  }
  flush()
  return passages
}
