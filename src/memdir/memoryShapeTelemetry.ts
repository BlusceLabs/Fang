/**
 * Memory-shape telemetry: records the shape (counts, sizes, types) of memory
 * reads and writes without recording their content (ant-only, gated by
 * MEMORY_SHAPE_TELEMETRY).
 */
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../services/analytics/index.js'
import type { MemoryScope } from '../utils/memoryFileDetection.js'
import type { MemoryHeader } from './memoryScan.js'

const asMeta = (value: string): AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS =>
  value as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS

/**
 * Record how many memories were scanned and how many the selector picked.
 * Fires even when nothing was selected: the selection rate needs the
 * denominator.
 */
export function logMemoryRecallShape(
  scanned: MemoryHeader[],
  selected: MemoryHeader[],
): void {
  const scannedTypes = new Set(scanned.map(m => m.type ?? 'unknown'))
  const selectedTypes = new Set(selected.map(m => m.type ?? 'unknown'))
  logEvent('tengu_memory_recall_shape', {
    scanned_count: scanned.length,
    selected_count: selected.length,
    selection_rate: scanned.length > 0 ? selected.length / scanned.length : 0,
    scanned_types: asMeta([...scannedTypes].join(',')),
    selected_types: asMeta([...selectedTypes].join(',')),
    with_description: scanned.filter(m => m.description !== null).length,
  })
}

/**
 * Record the shape of a memory file write (tool, scope, size) without the
 * written content.
 */
export function logMemoryWriteShape(
  toolName: string,
  toolInput: unknown,
  filePath: string,
  scope: MemoryScope,
): void {
  const input =
    typeof toolInput === 'object' && toolInput !== null
      ? (toolInput as { content?: unknown; new_string?: unknown })
      : {}
  const written =
    typeof input.content === 'string'
      ? input.content
      : typeof input.new_string === 'string'
        ? input.new_string
        : ''
  logEvent('tengu_memory_write_shape', {
    tool: asMeta(toolName),
    scope: asMeta(scope),
    chars: written.length,
    lines: written ? written.split('\n').length : 0,
    has_frontmatter: written.startsWith('---'),
    file_ext: asMeta(filePath.slice(filePath.lastIndexOf('.'))),
  })
}
