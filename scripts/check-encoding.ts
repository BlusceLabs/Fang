#!/usr/bin/env bun
/**
 * Fails on mojibake: UTF-8 text that was decoded as CP1252/Latin-1, which
 * turns an ellipsis or a middle dot into CP1252 garbage. The UI strings are
 * the usual victim, and the corruption is easy to miss in review.
 *
 * A candidate run is only reported when re-encoding it as CP1252 and decoding
 * it as UTF-8 succeeds, so legitimate accented text ("café") is not flagged.
 *
 * Run: bun scripts/check-encoding.ts
 */
import { readdirSync, readFileSync } from 'fs'
import { extname, join, relative } from 'path'

const ROOT = join(import.meta.dir, '..')
const SCAN = ['src', 'scripts', 'packages', 'docs', 'crates', '.github']
const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', 'coverage', '.turbo', '.venv'])
const TEXT_EXT = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.mdx', '.sh',
  '.ps1', '.toml', '.yml', '.yaml', '.rs', '.css', '.html',
])

const SPECIAL: Array<[number, number]> = [
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85],
  [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a],
  [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92],
  [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b], [0x0153, 0x9c],
  [0x017e, 0x9e], [0x0178, 0x9f],
]
const specialByte = new Map<number, number>(SPECIAL)
const continuation = new Set<string>()
for (let b = 0x80; b <= 0xbf; b++) continuation.add(String.fromCharCode(b))
for (const [cp, b] of SPECIAL) if (b >= 0x80 && b <= 0xbf) continuation.add(String.fromCharCode(cp))
const CONT_CLASS = [...continuation]
  .map(c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  .join('')
const RUN_RE = new RegExp(`[\\u00c2-\\u00f4][${CONT_CLASS}]{1,3}`, 'g')

function byteOf(cp: number): number | undefined {
  return cp <= 0xff ? cp : specialByte.get(cp)
}

function isMojibake(run: string): boolean {
  const bytes: number[] = []
  for (const ch of run) {
    const b = byteOf(ch.codePointAt(0)!)
    if (b === undefined) return false
    bytes.push(b)
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes))
    return true
  } catch {
    return false
  }
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(join(dir, entry.name))
    } else if (entry.isFile() && TEXT_EXT.has(extname(entry.name))) {
      yield join(dir, entry.name)
    }
  }
}

let hits = 0
for (const dir of SCAN) {
  for (const file of walk(join(ROOT, dir))) {
    const buffer = readFileSync(file)
    if (buffer.includes(0)) continue
    const text = buffer.toString('utf8')
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      for (const match of lines[i]!.matchAll(RUN_RE)) {
        if (!isMojibake(match[0])) continue
        hits++
        console.error(`${relative(ROOT, file)}:${i + 1}: ${match[0]}`)
      }
    }
  }
}

if (hits > 0) {
  console.error(`\n${hits} mojibake sequence(s) found; re-save the text as UTF-8`)
  process.exit(1)
}
console.log('no mojibake found')
