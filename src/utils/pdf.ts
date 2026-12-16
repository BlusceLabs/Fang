import { createCipheriv, createHash, randomUUID } from 'crypto'
import { mkdir, readdir, readFile } from 'fs/promises'
import { join } from 'path'
import {
  PDF_MAX_EXTRACT_SIZE,
  PDF_TARGET_RAW_SIZE,
} from '../constants/apiLimits.js'
import { errorMessage } from './errors.js'
import { execFileNoThrow } from './execFileNoThrow.js'
import { formatFileSize } from './format.js'
import { getFsImplementation } from './fsOperations.js'
import { getToolResultsDir } from './toolResultStorage.js'

export type PDFError = {
  reason:
    | 'empty'
    | 'too_large'
    | 'password_protected'
    | 'corrupted'
    | 'unknown'
    | 'unavailable'
  message: string
}

export type PDFResult<T> =
  | { success: true; data: T }
  | { success: false; error: PDFError }

// The standard security handler pads every password to 32 bytes with this
// string, so it also stands for an empty password.
const PDF_PASSWORD_PADDING = Buffer.from(
  '28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a',
  'hex',
)

type PdfValue =
  | string
  | number
  | boolean
  | Buffer
  | Map<string, PdfValue>
  | PdfValue[]
  | { ref: number; generation: number }
  | undefined

type PdfParseResult = { value: PdfValue; end: number }

const PDF_WHITESPACE = /[\0\t\n\f\r ]/

/**
 * Whether a PDF can only be opened with a password.
 *
 * Permissions-only encryption (an empty open password) opens without one and
 * providers accept it, so only the open password counts. A PDF whose
 * encryption dictionary cannot be parsed is assumed to open.
 */
export function needsPassword(bytes: Uint8Array): boolean {
  const buffer = Buffer.from(bytes)
  if (buffer.indexOf('/Encrypt') === -1) return false
  const text = buffer.toString('latin1')
  const encrypt = encryptDictionary(text)
  if (!encrypt) return false

  // Public-key handlers open only with the recipient's certificate.
  const filter = encrypt.get('Filter')
  if (typeof filter === 'string' && filter !== '/Standard') return true

  const revision = encrypt.get('R')
  const owner = encrypt.get('O')
  const user = encrypt.get('U')
  if (
    typeof revision !== 'number' ||
    !Buffer.isBuffer(owner) ||
    !Buffer.isBuffer(user)
  ) {
    return false
  }

  if (revision >= 5) {
    return !hardened(user.subarray(32, 40), revision).equals(
      user.subarray(0, 32),
    )
  }

  const id = lastPdfValue(
    text,
    'ID',
    value => Array.isArray(value) && Buffer.isBuffer(value[0]),
  )
  const first =
    Array.isArray(id) && Buffer.isBuffer(id[0]) ? id[0] : Buffer.alloc(0)
  const version = encrypt.get('V')
  const length = encrypt.get('Length')
  const key = fileKey({
    owner,
    permissions: encrypt.get('P'),
    id: first,
    revision,
    length:
      version === 4
        ? 16
        : revision === 2 || typeof length !== 'number'
          ? 5
          : length / 8,
    metadata: encrypt.get('EncryptMetadata') !== false,
  })
  if (revision === 2) {
    return !rc4(key, PDF_PASSWORD_PADDING).equals(user.subarray(0, 32))
  }

  let check: Buffer = createHash('md5')
    .update(PDF_PASSWORD_PADDING)
    .update(first)
    .digest()
  for (let round = 0; round < 20; round++) {
    check = rc4(
      key.map(byte => byte ^ round),
      check,
    )
  }
  return !check.equals(user.subarray(0, 16))
}

/** Algorithm 2 of ISO 32000-1, for the empty password. */
function fileKey(input: {
  owner: Buffer
  permissions: PdfValue
  id: Buffer
  revision: number
  length: number
  metadata: boolean
}): Buffer {
  const permissions = Buffer.alloc(4)
  permissions.writeInt32LE(
    typeof input.permissions === 'number' ? input.permissions | 0 : 0,
  )
  const hash = createHash('md5')
    .update(PDF_PASSWORD_PADDING)
    .update(input.owner.subarray(0, 32))
    .update(permissions)
    .update(input.id)
  if (input.revision >= 4 && !input.metadata) {
    hash.update(Buffer.from([0xff, 0xff, 0xff, 0xff]))
  }
  const key = hash.digest().subarray(0, input.length)
  if (input.revision < 3) return key

  let current = key
  for (let round = 0; round < 50; round++) {
    current = createHash('md5')
      .update(current)
      .digest()
      .subarray(0, input.length)
  }
  return current
}

/**
 * The AES-256 password hash for the empty password: plain SHA-256 at
 * revision 5, algorithm 2.B of ISO 32000-2 at revision 6.
 */
function hardened(salt: Buffer, revision: number): Buffer {
  let key = createHash('sha256').update(salt).digest()
  if (revision === 5) return key

  let last = 0
  for (let round = 0; round < 64 || last > round - 32; round++) {
    const cipher = createCipheriv(
      'aes-128-cbc',
      key.subarray(0, 16),
      key.subarray(16, 32),
    ).setAutoPadding(false)
    const repeated: Buffer[] = []
    for (let index = 0; index < 64; index++) repeated.push(key)
    const encrypted = Buffer.concat([
      cipher.update(Buffer.concat(repeated)),
      cipher.final(),
    ])
    let sum = 0
    for (let index = 0; index < 16 && index < encrypted.length; index++) {
      sum += encrypted[index] ?? 0
    }
    const algorithm = ['sha256', 'sha384', 'sha512'][sum % 3] ?? 'sha256'
    key = createHash(algorithm).update(encrypted).digest()
    last = encrypted[encrypted.length - 1] ?? 0
  }
  return key.subarray(0, 32)
}

function rc4(key: Uint8Array, data: Uint8Array): Buffer {
  const state = Uint8Array.from({ length: 256 }, (_, index) => index)
  let i = 0
  let j = 0
  for (i = 0; i < 256; i++) {
    const si = state[i] ?? 0
    const ki = key[i % key.length] ?? 0
    j = (j + si + ki) & 255
    const sj = state[j] ?? 0
    state[i] = sj
    state[j] = si
  }
  const out = Buffer.alloc(data.length)
  i = 0
  j = 0
  for (let index = 0; index < data.length; index++) {
    i = (i + 1) & 255
    const si = state[i] ?? 0
    j = (j + si) & 255
    const sj = state[j] ?? 0
    state[i] = sj
    state[j] = si
    const byte = data[index] ?? 0
    out[index] = byte ^ (state[(si + sj) & 255] ?? 0)
  }
  return out
}

/**
 * The newest trailer's /Encrypt entry, either the dictionary itself or a
 * reference to its object. The encryption dictionary is never inside an
 * object stream, so the object is found as plain text.
 */
function encryptDictionary(text: string): Map<string, PdfValue> | undefined {
  const value = lastPdfValue(text, 'Encrypt')
  if (value instanceof Map) return value
  if (typeof value !== 'object' || value === null || !('ref' in value)) {
    return undefined
  }
  if (
    typeof value.ref !== 'number' ||
    typeof value.generation !== 'number'
  ) {
    return undefined
  }
  const pattern = new RegExp(
    `(?<![0-9])${value.ref}\\s+${value.generation}\\s+obj(?![A-Za-z0-9])`,
    'g',
  )
  let objectEnd: number | undefined
  for (const match of text.matchAll(pattern)) {
    objectEnd = match.index + match[0].length
  }
  if (objectEnd === undefined) return undefined
  const dictionary = parsePdfValue(text, objectEnd)?.value
  return dictionary instanceof Map ? dictionary : undefined
}

function lastPdfValue(
  text: string,
  key: string,
  accept?: (value: PdfValue) => boolean,
): PdfValue {
  const matches = Array.from(
    text.matchAll(new RegExp(`/${key}(?![A-Za-z0-9#])`, 'g')),
  )
  for (let index = matches.length - 1; index >= 0; index--) {
    const match = matches[index]
    if (!match) continue
    const value = parsePdfValue(text, match.index + match[0].length)?.value
    if (!accept || accept(value)) return value
  }
  return undefined
}

/**
 * Reads the PDF object at `start`; names keep their slash, and anything
 * unknown parses as undefined.
 */
function parsePdfValue(
  text: string,
  start: number,
): PdfParseResult | undefined {
  const index = skipPdfWhitespace(text, start)
  const char = text[index]
  if (char === undefined) return undefined

  if (text.startsWith('<<', index)) {
    const map = new Map<string, PdfValue>()
    let at = skipPdfWhitespace(text, index + 2)
    while (at < text.length && !text.startsWith('>>', at)) {
      const key = parsePdfValue(text, at)
      if (typeof key?.value !== 'string' || !key.value.startsWith('/')) {
        return undefined
      }
      const value = parsePdfValue(text, key.end)
      if (!value) return undefined
      map.set(key.value.slice(1), value.value)
      at = skipPdfWhitespace(text, value.end)
    }
    return { value: map, end: at + 2 }
  }

  if (char === '<') {
    const end = text.indexOf('>', index)
    if (end === -1) return undefined
    const hex = text.slice(index + 1, end).replace(/[^0-9a-fA-F]/g, '')
    return {
      value: Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex'),
      end: end + 1,
    }
  }

  if (char === '(') return parsePdfLiteralString(text, index)

  if (char === '[') {
    const items: PdfValue[] = []
    let at = skipPdfWhitespace(text, index + 1)
    while (at < text.length && text[at] !== ']') {
      const item = parsePdfValue(text, at)
      if (!item) return undefined
      items.push(item.value)
      at = skipPdfWhitespace(text, item.end)
    }
    return { value: items, end: at + 1 }
  }

  const tokenMatch = /^\/?[^\0\t\n\f\r ()<>[\]{}/%]*/.exec(
    text.slice(index, index + 256),
  )
  if (!tokenMatch) return undefined
  const token = tokenMatch[0]
  const end = index + token.length
  if (token.startsWith('/')) return { value: token, end }
  if (token === 'true' || token === 'false') {
    return { value: token === 'true', end }
  }
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(token)) {
    return token.length === 0 ? undefined : { value: undefined, end }
  }
  const reference = /^\s+(\d+)\s+R(?![^\0\t\n\f\r ()<>[\]{}/%])/.exec(
    text.slice(end, end + 32),
  )
  if (reference && /^\d+$/.test(token)) {
    const generation = Number(reference[1])
    if (Number.isFinite(generation)) {
      return {
        value: { ref: Number(token), generation },
        end: end + reference[0].length,
      }
    }
  }
  return { value: Number(token), end }
}

function parsePdfLiteralString(
  text: string,
  start: number,
): PdfParseResult | undefined {
  const bytes: number[] = []
  let depth = 1
  for (let at = start + 1; at < text.length; at++) {
    const char = text[at]
    if (char === undefined) return undefined
    if (char === ')') {
      depth--
      if (depth === 0) return { value: Buffer.from(bytes), end: at + 1 }
      bytes.push(0x29)
      continue
    }
    if (char === '(') {
      depth++
      bytes.push(0x28)
      continue
    }
    if (char !== '\\') {
      bytes.push(char.charCodeAt(0))
      continue
    }
    at++
    const next = text[at]
    if (next === undefined) return undefined
    const octalMatch = /^[0-7]{1,3}/.exec(text.slice(at, at + 3))
    if (octalMatch) {
      const octal = octalMatch[0]
      bytes.push(parseInt(octal, 8) & 255)
      at += octal.length - 1
      continue
    }
    if (next === '\r' && text[at + 1] === '\n') at++
    if (next === '\r' || next === '\n') continue
    const escapes: Record<string, number> = {
      n: 10,
      r: 13,
      t: 9,
      b: 8,
      f: 12,
    }
    bytes.push(escapes[next] ?? next.charCodeAt(0))
  }
  return undefined
}

function skipPdfWhitespace(text: string, start: number): number {
  let at = start
  while (at < text.length) {
    const char = text[at]
    if (char === undefined) break
    if (PDF_WHITESPACE.test(char)) {
      at++
      continue
    }
    if (char !== '%') return at
    while (at < text.length && text[at] !== '\n' && text[at] !== '\r') at++
  }
  return at
}

/**
 * Read a PDF file and return it as base64-encoded data.
 * @param filePath Path to the PDF file
 * @returns Result containing PDF data or a structured error
 */
export async function readPDF(filePath: string): Promise<
  PDFResult<{
    type: 'pdf'
    file: {
      filePath: string
      base64: string
      originalSize: number
    }
  }>
> {
  try {
    const fs = getFsImplementation()
    const stats = await fs.stat(filePath)
    const originalSize = stats.size

    // Check if file is empty
    if (originalSize === 0) {
      return {
        success: false,
        error: { reason: 'empty', message: `PDF file is empty: ${filePath}` },
      }
    }

    // Check if PDF exceeds maximum size
    // The API has a 32MB total request limit. After base64 encoding (~33% larger),
    // a PDF must be under ~20MB raw to leave room for conversation context.
    if (originalSize > PDF_TARGET_RAW_SIZE) {
      return {
        success: false,
        error: {
          reason: 'too_large',
          message: `PDF file exceeds maximum allowed size of ${formatFileSize(PDF_TARGET_RAW_SIZE)}.`,
        },
      }
    }

    const fileBuffer = await readFile(filePath)

    // Validate PDF magic bytes — reject files that aren't actually PDFs
    // (e.g., HTML files renamed to .pdf) before they enter conversation context.
    // Once an invalid PDF document block is in the message history, every subsequent
    // API call fails with 400 "The PDF specified was not valid" and the session
    // becomes unrecoverable without /clear.
    const header = fileBuffer.subarray(0, 5).toString('ascii')
    if (!header.startsWith('%PDF-')) {
      return {
        success: false,
        error: {
          reason: 'corrupted',
          message: `File is not a valid PDF (missing %PDF- header): ${filePath}`,
        },
      }
    }

    if (needsPassword(fileBuffer)) {
      return {
        success: false,
        error: {
          reason: 'password_protected',
          message: `PDF is password-protected: ${filePath}. Please provide an unprotected version.`,
        },
      }
    }

    const base64 = fileBuffer.toString('base64')

    // Note: We cannot check page count here without parsing the PDF
    // The API will enforce the 100-page limit and return an error if exceeded

    return {
      success: true,
      data: {
        type: 'pdf',
        file: {
          filePath,
          base64,
          originalSize,
        },
      },
    }
  } catch (e: unknown) {
    return {
      success: false,
      error: {
        reason: 'unknown',
        message: errorMessage(e),
      },
    }
  }
}

/**
 * Get the number of pages in a PDF file using `pdfinfo` (from poppler-utils).
 * Returns `null` if pdfinfo is not available or if the page count cannot be determined.
 */
export async function getPDFPageCount(
  filePath: string,
): Promise<number | null> {
  const { code, stdout } = await execFileNoThrow('pdfinfo', [filePath], {
    timeout: 10_000,
    useCwd: false,
  })
  if (code !== 0) {
    return null
  }
  const match = /^Pages:\s+(\d+)/m.exec(stdout)
  if (!match) {
    return null
  }
  const count = parseInt(match[1]!, 10)
  return isNaN(count) ? null : count
}

export type PDFExtractPagesResult = {
  type: 'parts'
  file: {
    filePath: string
    originalSize: number
    count: number
    outputDir: string
  }
}

let pdftoppmAvailable: boolean | undefined

/**
 * Reset the pdftoppm availability cache. Used by tests only.
 */
export function resetPdftoppmCache(): void {
  pdftoppmAvailable = undefined
}

/**
 * Check whether the `pdftoppm` binary (from poppler-utils) is available.
 * The result is cached for the lifetime of the process.
 */
export async function isPdftoppmAvailable(): Promise<boolean> {
  if (pdftoppmAvailable !== undefined) return pdftoppmAvailable
  const { code, stderr } = await execFileNoThrow('pdftoppm', ['-v'], {
    timeout: 5000,
    useCwd: false,
  })
  // pdftoppm prints version info to stderr and exits 0 (or sometimes 99 on older versions)
  pdftoppmAvailable = code === 0 || stderr.length > 0
  return pdftoppmAvailable
}

/**
 * Extract PDF pages as JPEG images using pdftoppm.
 * Produces page-01.jpg, page-02.jpg, etc. in an output directory.
 * This enables reading large PDFs and works with all API providers.
 *
 * @param filePath Path to the PDF file
 * @param options Optional page range (1-indexed, inclusive)
 */
export async function extractPDFPages(
  filePath: string,
  options?: { firstPage?: number; lastPage?: number },
): Promise<PDFResult<PDFExtractPagesResult>> {
  try {
    const fs = getFsImplementation()
    const stats = await fs.stat(filePath)
    const originalSize = stats.size

    if (originalSize === 0) {
      return {
        success: false,
        error: { reason: 'empty', message: `PDF file is empty: ${filePath}` },
      }
    }

    if (originalSize > PDF_MAX_EXTRACT_SIZE) {
      return {
        success: false,
        error: {
          reason: 'too_large',
          message: `PDF file exceeds maximum allowed size for text extraction (${formatFileSize(PDF_MAX_EXTRACT_SIZE)}).`,
        },
      }
    }

    const available = await isPdftoppmAvailable()
    if (!available) {
      return {
        success: false,
        error: {
          reason: 'unavailable',
          message:
            'pdftoppm is not installed. Install poppler-utils (e.g. `brew install poppler` or `apt-get install poppler-utils`) to enable PDF page rendering.',
        },
      }
    }

    const uuid = randomUUID()
    const outputDir = join(getToolResultsDir(), `pdf-${uuid}`)
    await mkdir(outputDir, { recursive: true })

    // pdftoppm produces files like <prefix>-01.jpg, <prefix>-02.jpg, etc.
    const prefix = join(outputDir, 'page')
    const args = ['-jpeg', '-r', '100']
    if (options?.firstPage) {
      args.push('-f', String(options.firstPage))
    }
    if (options?.lastPage && options.lastPage !== Infinity) {
      args.push('-l', String(options.lastPage))
    }
    args.push(filePath, prefix)
    const { code, stderr } = await execFileNoThrow('pdftoppm', args, {
      timeout: 120_000,
      useCwd: false,
    })

    if (code !== 0) {
      if (/password/i.test(stderr)) {
        return {
          success: false,
          error: {
            reason: 'password_protected',
            message:
              'PDF is password-protected. Please provide an unprotected version.',
          },
        }
      }
      if (/damaged|corrupt|invalid/i.test(stderr)) {
        return {
          success: false,
          error: {
            reason: 'corrupted',
            message: 'PDF file is corrupted or invalid.',
          },
        }
      }
      return {
        success: false,
        error: { reason: 'unknown', message: `pdftoppm failed: ${stderr}` },
      }
    }

    // Read generated image files and sort naturally
    const entries = await readdir(outputDir)
    const imageFiles = entries.filter(f => f.endsWith('.jpg')).sort()
    const pageCount = imageFiles.length

    if (pageCount === 0) {
      return {
        success: false,
        error: {
          reason: 'corrupted',
          message: 'pdftoppm produced no output pages. The PDF may be invalid.',
        },
      }
    }

    const count = imageFiles.length

    return {
      success: true,
      data: {
        type: 'parts',
        file: {
          filePath,
          originalSize,
          outputDir,
          count,
        },
      },
    }
  } catch (e: unknown) {
    return {
      success: false,
      error: {
        reason: 'unknown',
        message: errorMessage(e),
      },
    }
  }
}
