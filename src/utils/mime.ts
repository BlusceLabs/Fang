/**
 * Media type sniffing from magic bytes.
 *
 * File extensions and client-supplied MIME types are hints, not proof. The
 * API rejects mismatched or corrupt image payloads with a 400 that then
 * poisons the conversation, so reads and the API boundary both sniff the
 * bytes they are about to send.
 */

export type SupportedImageMediaType =
  | 'image/png'
  | 'image/jpeg'
  | 'image/gif'
  | 'image/webp'

export type DetectedMedia =
  | SupportedImageMediaType
  | 'image/bmp'
  | 'image/avif'
  | 'image/heic'
  | 'application/pdf'

export const SUPPORTED_IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

export function isSupportedImageMediaType(
  mime: string | undefined,
): mime is SupportedImageMediaType {
  return mime !== undefined && SUPPORTED_IMAGE_MEDIA_TYPES.has(mime)
}

export function mimeEssence(mime: string): string {
  return (mime.split(';', 1)[0] ?? '').trim().toLowerCase()
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false
  return prefix.every((value, index) => bytes[index] === value)
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  const limit = Math.min(end, bytes.length)
  let out = ''
  for (let index = start; index < limit; index++) {
    out += String.fromCharCode(bytes[index] ?? 0)
  }
  return out
}

function containsBytes(
  bytes: Uint8Array,
  needle: readonly number[],
  start = 0,
  end = bytes.length,
): boolean {
  const limit = Math.min(end, bytes.length) - needle.length
  for (let index = start; index <= limit; index++) {
    let found = true
    for (let offset = 0; offset < needle.length; offset++) {
      if (bytes[index + offset] !== needle[offset]) {
        found = false
        break
      }
    }
    if (found) return true
  }
  return false
}

export function isTextBytes(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return true
  let controls = 0
  for (const byte of bytes) {
    if (byte === 0) return false
    if (byte < 9 || (byte > 13 && byte < 32)) controls++
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true })
  } catch {
    return false
  }
  return controls / bytes.length <= 0.3
}

/**
 * Sniff a media type from the leading bytes of a file. Returns undefined when
 * the bytes do not match a format we recognize.
 */
export function detectMediaFromBuffer(
  bytes: Uint8Array,
): DetectedMedia | undefined {
  // PNG: full 8-byte signature, not just the first four bytes.
  if (
    startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  ) {
    return 'image/png'
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'

  const gifSignature = ascii(bytes, 0, 6)
  if (gifSignature === 'GIF87a' || gifSignature === 'GIF89a') {
    return 'image/gif'
  }

  if (
    bytes.length >= 12 &&
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && // RIFF
    ascii(bytes, 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }

  // BMP: validate the declared pixel offset against a known DIB header size
  // so plain "BM..." text files are not mistaken for bitmaps.
  if (bytes.length >= 18 && startsWith(bytes, [0x42, 0x4d])) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const pixels = view.getUint32(10, true)
    const dib = view.getUint32(14, true)
    if (
      [12, 16, 40, 52, 56, 64, 108, 124].includes(dib) &&
      pixels >= 14 + dib
    ) {
      return 'image/bmp'
    }
  }

  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return 'application/pdf'
  }

  // ISO-BMFF still images (AVIF / HEIC) share the ftyp box prefix with MP4.
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12)
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
    if (
      brand === 'heic' ||
      brand === 'heix' ||
      brand === 'hevc' ||
      brand === 'hevx' ||
      brand === 'mif1' ||
      brand === 'msf1'
    ) {
      return 'image/heic'
    }
  }

  // PDFs with junk prepended (some generators add a BOM or script prefix).
  const head = bytes.subarray(0, 1024)
  if (
    containsBytes(head, [0x25, 0x50, 0x44, 0x46, 0x2d]) &&
    !isTextBytes(bytes)
  ) {
    return 'application/pdf'
  }

  return undefined
}

/**
 * Sniff a media type, falling back to text/plain or application/octet-stream.
 */
export function detectMedia(bytes: Uint8Array): string {
  return (
    detectMediaFromBuffer(bytes) ??
    (isTextBytes(bytes) ? 'text/plain' : 'application/octet-stream')
  )
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

function validBase64(value: string): boolean {
  return (
    value.length > 0 &&
    value.length % 4 !== 1 &&
    BASE64_PATTERN.test(value) &&
    (!value.endsWith('=') || value.length % 4 === 0)
  )
}

/**
 * Validates non-empty standard base64, ignoring ASCII whitespace.
 */
export function isValidBase64(value: string): boolean {
  if (value.length === 0) return false
  if (!/\s/.test(value)) return validBase64(value)
  return validBase64(value.replace(/\s+/g, ''))
}

/**
 * Sniffs media magic bytes from the leading bytes decoded from base64.
 */
export function detectMediaFromBase64(
  value: string,
): DetectedMedia | undefined {
  const sample = /\s/.test(value.slice(0, 96))
    ? value.slice(0, 256).replace(/\s+/g, '')
    : value
  const head = sample.slice(0, 64)
  if (head.length < 4) return undefined
  const decoded = Buffer.from(
    head.slice(0, head.length - (head.length % 4)),
    'base64',
  )
  return detectMediaFromBuffer(decoded)
}
