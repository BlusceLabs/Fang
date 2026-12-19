/**
 * Region cropping for image reads.
 *
 * Crops a region given in ORIGINAL-image pixel coordinates BEFORE any
 * downscaling, so a zoom keeps the full resolution budget. Coordinates clamp
 * to the image bounds; a zero-area or inverted region is rejected with an
 * error naming the real dimensions.
 */
import { getImageProcessor } from './imageProcessor.js'

export type RegionOffset = { x: number; y: number; width: number; height: number }

export type CroppedRegion = { buffer: Buffer; offset: RegionOffset }

/**
 * Crop `region` = `[x1, y1, x2, y2]` out of the image buffer as PNG.
 *
 * Throws with a user-facing message for a malformed region, one that clamps
 * to zero area, or an undecodable image.
 */
export async function cropImageRegion(
  buffer: Buffer,
  region: readonly number[],
): Promise<CroppedRegion> {
  if (
    region.length !== 4 ||
    !region.every(value => typeof value === 'number' && Number.isInteger(value))
  ) {
    throw new Error(
      'Invalid region: expected [x1, y1, x2, y2] as four integers (pixel coordinates in the original image).',
    )
  }
  const sharp = await getImageProcessor()
  const image = sharp(buffer)
  const metadata = await image.metadata()
  const width = metadata.width ?? 0
  const height = metadata.height ?? 0
  if (width <= 0 || height <= 0) {
    throw new Error('Could not read the image dimensions for region cropping.')
  }
  const extractor = image.extract
  if (typeof extractor !== 'function') {
    throw new Error(
      'Region cropping is not supported by this image processor. Read the whole image instead.',
    )
  }

  const [x1, y1, x2, y2] = region as [number, number, number, number]
  const clamp = (value: number, max: number): number =>
    Math.max(0, Math.min(value, max))
  const cx1 = clamp(x1, width)
  const cy1 = clamp(y1, height)
  const cx2 = clamp(x2, width)
  const cy2 = clamp(y2, height)
  if (cx2 <= cx1 || cy2 <= cy1) {
    throw new Error(
      `Invalid region [${x1}, ${y1}, ${x2}, ${y2}]: crops to zero area after clamping to the image bounds. ` +
        `The image is ${width}x${height} px - pick x1<x2 and y1<y2 inside [0, 0, ${width}, ${height}].`,
    )
  }

  const cropped = await extractor
    .call(image, { left: cx1, top: cy1, width: cx2 - cx1, height: cy2 - cy1 })
    .png()
    .toBuffer()
  return {
    buffer: cropped,
    offset: { x: cx1, y: cy1, width: cx2 - cx1, height: cy2 - cy1 },
  }
}

/** One-sentence coordinate note for a cropped read, or null when no region was applied. */
export function regionNote(offset: RegionOffset | null): string | null {
  if (offset === null) return null
  return (
    `Analysis was performed on a cropped region of the original image starting at ` +
    `offset (${offset.x}, ${offset.y}) and ${offset.width}x${offset.height} px; coordinates ` +
    `are relative to that crop origin - add the offset to map back to the full image.`
  )
}
