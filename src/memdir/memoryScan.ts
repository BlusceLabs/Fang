/**
 * Memory-directory scanning primitives. Split out of findRelevantMemories.ts
 * so extractMemories can import the scan without pulling in sideQuery and
 * the API-client chain (which closed a cycle through memdir.ts — #25372).
 */

import { readdir } from 'fs/promises'
import { basename, join } from 'path'
import {
  type FrontmatterData,
  parseFrontmatter,
} from '../utils/frontmatterParser.js'
import { readFileInRange } from '../utils/readFileInRange.js'
import { type MemoryType, parseMemoryType } from './memoryTypes.js'

export type MemoryHeader = {
  filename: string
  filePath: string
  mtimeMs: number
  description: string | null
  type: MemoryType | undefined
  /** Wiki-link targets referenced by this memory (`[[target]]`, `![[target]]`). */
  links: string[]
  /** Tags from frontmatter and inline `#tags`, lowercased. */
  tags: string[]
}

const MAX_MEMORY_FILES = 200
// Enough for the frontmatter plus the body of a typical memory note; links
// and tags can appear anywhere in the note.
const MAX_MEMORY_FILE_BYTES = 64 * 1024

// [[target]], [[target|alias]], [[target#heading]], ![[embed]]
const WIKILINK_PATTERN = /!?\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g
// #tag at a word boundary (not #headings, not URLs with #fragments).
const INLINE_TAG_PATTERN = /(^|[\s(])#([\p{L}\p{N}][\p{L}\p{N}_/-]*)/gu

/** Wiki-link targets in a memory body, normalized and deduplicated. */
export function parseMemoryLinks(content: string): string[] {
  const links = new Set<string>()
  for (const match of content.matchAll(WIKILINK_PATTERN)) {
    const target = normalizeLinkTarget(match[1] ?? '')
    if (target) links.add(target)
  }
  return [...links]
}

/** Frontmatter `tags:` plus inline `#tags`, normalized and deduplicated. */
export function parseMemoryTags(
  frontmatter: FrontmatterData,
  content: string,
): string[] {
  const tags = new Set<string>()
  const raw = frontmatter.tags
  const addTag = (value: unknown) => {
    if (typeof value !== 'string') return
    const tag = value.trim().replace(/^#/, '').toLowerCase()
    if (tag) tags.add(tag)
  }
  if (Array.isArray(raw)) {
    for (const tag of raw) addTag(tag)
  } else if (typeof raw === 'string') {
    for (const tag of raw.split(/[,\s]+/)) addTag(tag)
  }
  for (const match of content.matchAll(INLINE_TAG_PATTERN)) {
    addTag(match[2])
  }
  return [...tags]
}

/**
 * Canonical form for matching a wiki-link target to a memory file: lowercase,
 * forward slashes, no leading ./, no .md extension.
 */
export function normalizeLinkTarget(target: string): string {
  return target
    .trim()
    .toLowerCase()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\.md$/, '')
}

/**
 * Scan a memory directory for .md files, read their frontmatter, links and
 * tags, and return a header list sorted newest-first (capped at
 * MAX_MEMORY_FILES). Shared by findRelevantMemories (query-time recall) and
 * extractMemories (pre-injects the listing so the extraction agent doesn't
 * spend a turn on `ls`).
 *
 * Single-pass: readFileInRange stats internally and returns mtimeMs, so we
 * read-then-sort rather than stat-sort-read. For the common case (N ≤ 200)
 * this halves syscalls vs a separate stat round; for large N we read a few
 * extra small files but still avoid the double-stat on the surviving 200.
 */
export async function scanMemoryFiles(
  memoryDir: string,
  signal: AbortSignal,
): Promise<MemoryHeader[]> {
  try {
    const entries = await readdir(memoryDir, { recursive: true })
    const mdFiles = entries.filter(
      f => f.endsWith('.md') && basename(f) !== 'MEMORY.md',
    )

    const headerResults = await Promise.allSettled(
      mdFiles.map(async (relativePath): Promise<MemoryHeader> => {
        const filePath = join(memoryDir, relativePath)
        const { content, mtimeMs } = await readFileInRange(
          filePath,
          0,
          undefined,
          MAX_MEMORY_FILE_BYTES,
          signal,
          { truncateOnByteLimit: true },
        )
        const { frontmatter, content: body } = parseFrontmatter(
          content,
          filePath,
        )
        return {
          filename: relativePath,
          filePath,
          mtimeMs,
          description: frontmatter.description || null,
          type: parseMemoryType(frontmatter.type),
          links: parseMemoryLinks(body),
          tags: parseMemoryTags(frontmatter, body),
        }
      }),
    )

    return headerResults
      .filter(
        (r): r is PromiseFulfilledResult<MemoryHeader> =>
          r.status === 'fulfilled',
      )
      .map(r => r.value)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_MEMORY_FILES)
  } catch {
    return []
  }
}

/**
 * Format memory headers as a text manifest: one line per file with
 * [type] filename (timestamp): description #tags. Used by both the recall
 * selector prompt and the extraction-agent prompt.
 */
export function formatMemoryManifest(memories: MemoryHeader[]): string {
  return memories
    .map(m => {
      const tag = m.type ? `[${m.type}] ` : ''
      const ts = new Date(m.mtimeMs).toISOString()
      const tags = m.tags.length > 0 ? ` ${m.tags.map(t => `#${t}`).join(' ')}` : ''
      return m.description
        ? `- ${tag}${m.filename} (${ts}): ${m.description}${tags}`
        : `- ${tag}${m.filename} (${ts})${tags}`
    })
    .join('\n')
}
