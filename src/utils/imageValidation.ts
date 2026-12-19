import { API_IMAGE_MAX_BASE64_SIZE } from '../constants/apiLimits.js'
import { logEvent } from '../services/analytics/index.js'
import { formatFileSize } from './format.js'
import {
  detectMediaFromBase64,
  isSupportedImageMediaType,
  isValidBase64,
  mimeEssence,
} from './mime.js'

/**
 * What an image's first bytes say it is. HEIC and AVIF are both ISO-BMFF
 * (`ftyp`), told apart by their brand list; `svg` has no magic bytes at all.
 */
export type ImageKind =
  | 'png'
  | 'jpeg'
  | 'gif'
  | 'webp'
  | 'bmp'
  | 'tiff'
  | 'svg'
  | 'heic'
  | 'avif'

/** Brands that identify AV1-coded AVIF images. */
const AVIF_BRANDS = new Set(['avif', 'avis', 'av01'])
/** Brands that identify HEVC-coded (or generic) HEIF images. */
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'])

/**
 * Detect the image kind from magic bytes (authoritative; the extension is
 * never trusted), or null when nothing is recognized. Only the first 64
 * bytes are read.
 *
 * For ISO-BMFF the brand scan is bounded by the declared `ftyp` box size, so
 * brands are never read out of a following box. A malformed size (< 16) fails
 * closed: no compatible brand is scanned.
 */
export function detectImageKind(buffer: Uint8Array): ImageKind | null {
  const header = buffer.subarray(0, 64)
  const text = (start: number, end: number): string =>
    Buffer.from(header.subarray(start, end)).toString('latin1')
  const startsWith = (bytes: number[], offset = 0): boolean =>
    bytes.every((byte, index) => header[offset + index] === byte)

  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (startsWith([0xff, 0xd8, 0xff])) return 'jpeg'
  if (text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a') return 'gif'
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp'
  if (startsWith([0x49, 0x49, 0x2a, 0x00]) || startsWith([0x4d, 0x4d, 0x00, 0x2a])) {
    return 'tiff'
  }
  // 'BM' alone matches ordinary text, so a BMP needs its full 14-byte header
  // with the reserved fields zero.
  if (
    header.length >= 26 &&
    text(0, 2) === 'BM' &&
    header[6] === 0 &&
    header[7] === 0 &&
    header[8] === 0 &&
    header[9] === 0
  ) {
    return 'bmp'
  }

  if (header.length >= 12 && text(4, 8) === 'ftyp') {
    const major = text(8, 12)
    const boxSize =
      ((header[0]! << 24) | (header[1]! << 16) | (header[2]! << 8) | header[3]!) >>> 0
    const limit = boxSize < 16 ? 16 : Math.min(boxSize, header.length)
    const brands = new Set([major])
    for (let index = 16; index < limit - 3; index += 4) {
      brands.add(text(index, index + 4))
    }
    // AV1-coded brands win over the generic HEIF ones when both appear: an
    // AVIF file routinely carries 'mif1' as its major brand.
    if ([...brands].some(brand => AVIF_BRANDS.has(brand))) return 'avif'
    if ([...brands].some(brand => HEIF_BRANDS.has(brand))) return 'heic'
  }

  // SVG is text: skip a BOM, whitespace, an XML declaration or a doctype.
  const head = Buffer.from(header).toString('utf8').replace(/^\uFEFF/, '')
  if (/<svg[\s>]/i.test(head.slice(0, 512))) return 'svg'
  return null
}

/**
 * A one-sentence explanation and fix for a recognized-but-unsupported kind,
 * or null when the bytes are simply not an image.
 */
export function describeUnsupportedImage(kind: ImageKind | null): string | null {
  switch (kind) {
    case 'heic':
      return 'This is a HEIC/HEIF image (common for iPhone photos), which the vision API cannot read inline. Convert it to PNG or JPEG first.'
    case 'avif':
      return 'This is an AVIF image, which the vision API cannot read inline. Convert it to PNG or JPEG first.'
    case 'svg':
      return 'This is an SVG, which has no inline image form here. Rasterize it to PNG first (open it in a browser and screenshot it, or use a converter).'
    case 'bmp':
    case 'tiff':
      return `This is a ${kind.toUpperCase()} image, which the vision API does not accept inline. Convert it to PNG or JPEG first.`
    default:
      return null
  }
}

/**
 * Information about an oversized image.
 */
export type OversizedImage = {
  index: number
  size: number
}

/**
 * Error thrown when an image payload is not valid base64 or is not one of the
 * image formats the vision API accepts (PNG, JPEG, GIF, WebP).
 */
export class ImageFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImageFormatError'
  }
}

/**
 * Error thrown when one or more images exceed the API size limit.
 */
export class ImageSizeError extends Error {
  constructor(oversizedImages: OversizedImage[], maxSize: number) {
    let message: string
    const firstImage = oversizedImages[0]
    if (oversizedImages.length === 1 && firstImage) {
      message =
        `Image base64 size (${formatFileSize(firstImage.size)}) exceeds API limit (${formatFileSize(maxSize)}). ` +
        `Please resize the image before sending.`
    } else {
      message =
        `${oversizedImages.length} images exceed the API limit (${formatFileSize(maxSize)}): ` +
        oversizedImages
          .map(img => `Image ${img.index}: ${formatFileSize(img.size)}`)
          .join(', ') +
        `. Please resize these images before sending.`
    }
    super(message)
    this.name = 'ImageSizeError'
  }
}

/**
 * Type guard to check if a block is a base64 image block
 */
function isBase64ImageBlock(
  block: unknown,
): block is {
  type: 'image'
  source: { type: 'base64'; data: string; media_type?: string }
} {
  if (typeof block !== 'object' || block === null) return false
  const b = block as Record<string, unknown>
  if (b.type !== 'image') return false
  if (typeof b.source !== 'object' || b.source === null) return false
  const source = b.source as Record<string, unknown>
  return source.type === 'base64' && typeof source.data === 'string'
}

/**
 * Validates that all images in messages are within the API size limit and
 * that their base64 payloads actually match a supported image format.
 * This is a safety net at the API boundary to catch invalid or oversized
 * images that may have slipped through upstream processing.
 *
 * Note: The API's 5MB limit applies to the base64-encoded string length,
 * not the decoded raw bytes.
 *
 * Works with both UserMessage/AssistantMessage types (which have { type, message })
 * and raw MessageParam types (which have { role, content }).
 *
 * @param messages - Array of messages to validate
 * @throws ImageFormatError if an image payload is malformed or unsupported
 * @throws ImageSizeError if any image exceeds the API limit
 */
export function validateImagesForAPI(messages: unknown[]): void {
  const oversizedImages: OversizedImage[] = []
  const formatProblems: string[] = []
  let imageIndex = 0

  for (const msg of messages) {
    if (typeof msg !== 'object' || msg === null) continue

    const m = msg as Record<string, unknown>

    // Handle wrapped message format { type: 'user', message: { role, content } }
    // Only check user messages
    if (m.type !== 'user') continue

    const innerMessage = m.message as Record<string, unknown> | undefined
    if (!innerMessage) continue

    const content = innerMessage.content
    if (typeof content === 'string' || !Array.isArray(content)) continue

    for (const block of content) {
      if (!isBase64ImageBlock(block)) continue
      imageIndex++
      const data = block.source.data
      const declared = block.source.media_type

      if (!isValidBase64(data)) {
        formatProblems.push(
          `Image ${imageIndex} has invalid base64 data.`,
        )
      } else {
        const detected = detectMediaFromBase64(data)
        if (!isSupportedImageMediaType(detected)) {
          formatProblems.push(
            `Image ${imageIndex} is not a valid PNG, JPEG, GIF, or WebP image` +
              (detected ? ` (detected ${detected}).` : '.'),
          )
        } else if (
          declared !== undefined &&
          mimeEssence(declared) !== detected
        ) {
          formatProblems.push(
            `Image ${imageIndex} declares ${mimeEssence(declared)} but its bytes are ${detected}.`,
          )
        }
      }

      // Check the base64-encoded string length directly (not decoded bytes)
      // The API limit applies to the base64 payload size
      const base64Size = data.length
      if (base64Size > API_IMAGE_MAX_BASE64_SIZE) {
        logEvent('tengu_image_api_validation_failed', {
          base64_size_bytes: base64Size,
          max_bytes: API_IMAGE_MAX_BASE64_SIZE,
        })
        oversizedImages.push({ index: imageIndex, size: base64Size })
      }
    }
  }

  if (formatProblems.length > 0) {
    const shown = formatProblems.slice(0, 3).join(' ')
    const extra =
      formatProblems.length > 3
        ? ` (${formatProblems.length - 3} more image issue(s))`
        : ''
    throw new ImageFormatError(
      `${shown}${extra} Remove or replace the invalid image before sending.`,
    )
  }

  if (oversizedImages.length > 0) {
    throw new ImageSizeError(oversizedImages, API_IMAGE_MAX_BASE64_SIZE)
  }
}
