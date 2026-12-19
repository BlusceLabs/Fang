#!/usr/bin/env bun
/**
 * Self-checks for image-kind detection (this checkout has no test framework;
 * scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-image-kinds.ts
 */
import {
  describeUnsupportedImage,
  detectImageKind,
} from '../src/utils/imageValidation.js'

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

const bytes = (...parts: Array<number[] | string>): Uint8Array => {
  const out: number[] = []
  for (const part of parts) {
    if (typeof part === 'string') {
      for (const char of part) out.push(char.charCodeAt(0))
    } else {
      out.push(...part)
    }
  }
  return Uint8Array.from(out)
}

const u32 = (value: number): number[] => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
]

/** An ISO-BMFF `ftyp` box: size, 'ftyp', major brand, minor version, compatible brands. */
function ftypBox(major: string, compatible: string[], declaredSize?: number): Uint8Array {
  const ascii = (text: string): number[] => [...text].map(c => c.charCodeAt(0))
  const brands = compatible.flatMap(ascii)
  const size = declaredSize ?? 16 + brands.length
  return bytes(u32(size), 'ftyp', ascii(major), u32(0), brands)
}

// -- classic formats ---------------------------------------------------------
check('png', detectImageKind(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])) === 'png')
check('jpeg', detectImageKind(bytes([0xff, 0xd8, 0xff, 0xe0])) === 'jpeg')
check('gif87a', detectImageKind(bytes('GIF87a...')) === 'gif')
check('gif89a', detectImageKind(bytes('GIF89a...')) === 'gif')
check('webp', detectImageKind(bytes('RIFF', u32(100), 'WEBPVP8 ')) === 'webp')
check('riff but not webp', detectImageKind(bytes('RIFF', u32(100), 'WAVEfmt ')) === null)
check('tiff little-endian', detectImageKind(bytes([0x49, 0x49, 0x2a, 0x00, 0, 0])) === 'tiff')
check('tiff big-endian', detectImageKind(bytes([0x4d, 0x4d, 0x00, 0x2a, 0, 0])) === 'tiff')

// -- bmp: the header check, not just 'BM' -------------------------------------
const bmpHeader = (reserved: number[]): Uint8Array =>
  bytes(
    'BM',
    [0x36, 0x04, 0x00, 0x00], // file size
    reserved,
    [0x36, 0x00, 0x00, 0x00], // pixel data offset
    u32(40), // DIB header size
    new Array<number>(40).fill(0), // the DIB header itself
  )
check('a real bmp header', detectImageKind(bmpHeader([0, 0, 0, 0])) === 'bmp')
check('"BM" text is not a bmp', detectImageKind(bytes('BMW is a car maker, not a bitmap')) === null)
check(
  'a bmp with nonzero reserved fields is not accepted',
  detectImageKind(bmpHeader([1, 2, 3, 4])) === null,
)

// -- svg -----------------------------------------------------------------------
check('plain svg', detectImageKind(bytes('<svg xmlns="http://www.w3.org/2000/svg">')) === 'svg')
check('svg after a BOM', detectImageKind(bytes('\uFEFF<svg>')) === 'svg')
check('svg after an xml declaration', detectImageKind(bytes('<?xml version="1.0"?>\n<svg>')) === 'svg')
check('svg after a doctype', detectImageKind(bytes('<!doctype svg>\n<svg>')) === 'svg')
check('"<svgfoo" is not svg', detectImageKind(bytes('<svgfoo>')) === null)

// -- iso-bmff: heic vs avif ---------------------------------------------------
check('heic major brand', detectImageKind(ftypBox('heic', [])) === 'heic')
check('mif1 alone is generic heif', detectImageKind(ftypBox('mif1', [])) === 'heic')
check(
  'avif wins when it is only a compatible brand',
  detectImageKind(ftypBox('mif1', ['avif'])) === 'avif',
)
check(
  'heic wins when no av1 brand is present',
  detectImageKind(ftypBox('mif1', ['heic'])) === 'heic',
)
check(
  'a brand after the declared box size is not scanned',
  detectImageKind(ftypBox('mif1', ['avif'], 16)) === 'heic',
  'avif sits past the declared 16-byte box',
)
check(
  'a malformed box size fails closed',
  detectImageKind(ftypBox('mif1', ['avif'], 4)) === 'heic',
  'size 4 is clamped to the header length, so avif is not read',
)
check('an unknown ftyp brand is null', detectImageKind(ftypBox('zzzz', [])) === null)

// -- junk -------------------------------------------------------------------------
check('empty input', detectImageKind(new Uint8Array()) === null)
check('text', detectImageKind(bytes('hello world')) === null)

// -- guidance -------------------------------------------------------------------
check('heic names the conversion', describeUnsupportedImage('heic')?.includes('PNG') === true)
check('avif names the conversion', describeUnsupportedImage('avif')?.includes('PNG') === true)
check('svg names rasterizing', describeUnsupportedImage('svg')?.includes('Rasterize') === true)
check('bmp names the format', describeUnsupportedImage('bmp')?.includes('BMP') === true)
check('an unknown kind has no guidance', describeUnsupportedImage(null) === null)
check('png is supported, no guidance', describeUnsupportedImage('png') === null)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
