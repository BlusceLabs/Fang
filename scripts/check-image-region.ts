#!/usr/bin/env bun
/**
 * Self-checks for image region cropping (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-image-region.ts
 */
import { getImageProcessor } from '../src/tools/FileReadTool/imageProcessor.js'
import {
  cropImageRegion,
  regionNote,
} from '../src/tools/FileReadTool/imageRegion.js'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}
async function errorOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

// A recognizable 100x50 image: left half red, right half blue.
const sharp = await getImageProcessor()
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">' +
  '<rect x="0" y="0" width="50" height="50" fill="#ff0000"/>' +
  '<rect x="50" y="0" width="50" height="50" fill="#0000ff"/></svg>'
const source = await sharp(Buffer.from(svg)).png().toBuffer()

// -- a normal crop keeps the requested pixels -------------------------------
const region = await cropImageRegion(source, [40, 10, 60, 20])
const metadata = await sharp(region.buffer).metadata()
check(
  'the crop has the requested size',
  metadata.width === 20 && metadata.height === 10,
  `${metadata.width}x${metadata.height}`,
)
check(
  'the offset is reported',
  JSON.stringify(region.offset) ===
    JSON.stringify({ x: 40, y: 10, width: 20, height: 10 }),
  JSON.stringify(region.offset),
)

// The crop spans the red/blue boundary: its left column is red, its right blue.
const { data } = await sharp(region.buffer)
  .raw()
  .toBuffer({ resolveWithObject: true })
const pixel = (x: number): number[] => {
  const index = (0 * metadata.width! + x) * 3
  return [data[index]!, data[index + 1]!, data[index + 2]!]
}
check('the crop starts in the red half', pixel(0)[0]! > 200 && pixel(0)[2]! < 60, pixel(0).join(','))
check('the crop ends in the blue half', pixel(19)[2]! > 200 && pixel(19)[0]! < 60, pixel(19).join(','))

// -- clamping -----------------------------------------------------------------
const clamped = await cropImageRegion(source, [90, 40, 500, 500])
check(
  'coordinates clamp to the image bounds',
  clamped.offset.width === 10 && clamped.offset.height === 10,
  JSON.stringify(clamped.offset),
)

// -- rejections -------------------------------------------------------------------
const inverted = await errorOf(() => cropImageRegion(source, [60, 10, 40, 20]))
check(
  'an inverted region names the real dimensions',
  inverted.includes('zero area') && inverted.includes('100x50'),
  inverted.slice(0, 120),
)
const outside = await errorOf(() => cropImageRegion(source, [200, 200, 300, 300]))
check('an out-of-bounds region is rejected', outside.includes('zero area'))

for (const bad of [[1, 2, 3], [1, 2, 3, 'x'], [1.5, 2, 3, 4]] as unknown as number[][]) {
  const message = await errorOf(() => cropImageRegion(source, bad))
  check(
    `a malformed region ${JSON.stringify(bad)} is rejected`,
    message.includes('Invalid region'),
    message.slice(0, 80),
  )
}

// -- the coordinate note -------------------------------------------------------
check('no region means no note', regionNote(null) === null)
const note = regionNote(region.offset) ?? ''
check(
  'the note discloses the offset and size',
  note.includes('(40, 10)') && note.includes('20x10'),
  note.slice(0, 120),
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
