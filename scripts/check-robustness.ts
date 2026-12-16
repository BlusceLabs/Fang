/**
 * Checks for the media/PDF/MCP robustness fixes:
 * - magic-byte image sniffing and API-boundary image validation
 * - password-protected PDF detection
 * - `ui://` MCP resources hidden from the model
 *
 *   bun scripts/check-robustness.ts
 */
import { createHash } from 'crypto'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  detectMedia,
  detectMediaFromBase64,
  detectMediaFromBuffer,
  isValidBase64,
} from '../src/utils/mime.js'
import {
  ImageFormatError,
  ImageSizeError,
  validateImagesForAPI,
} from '../src/utils/imageValidation.js'
import { readImageWithTokenBudget } from '../src/tools/FileReadTool/FileReadTool.js'
import { needsPassword, readPDF } from '../src/utils/pdf.js'
import { fetchResourcesForClient } from '../src/services/mcp/client.js'
import { ListMcpResourcesTool } from '../src/tools/ListMcpResourcesTool/ListMcpResourcesTool.js'
import type {
  ConnectedMCPServer,
  ScopedMcpServerConfig,
} from '../src/services/mcp/types.js'
import type { ToolUseContext } from '../src/Tool.js'

Object.assign(globalThis, { MACRO: { VERSION: 'test' } })
process.env.NODE_ENV = 'test'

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

const root = join(tmpdir(), `fang-robustness-check-${Date.now()}`)
mkdirSync(root, { recursive: true })

// ── MIME sniffing ──────────────────────────────────────────────────────────
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const pngBytes = Buffer.from(PNG_1X1, 'base64')
const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')
const webpBytes = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPVP8 ', 'latin1'),
])
const bmpBytes = Buffer.alloc(30)
bmpBytes.write('BM', 0, 'latin1')
bmpBytes.writeUInt32LE(54, 10)
bmpBytes.writeUInt32LE(40, 14)

check('png sniffed from magic bytes', detectMediaFromBuffer(pngBytes) === 'image/png')
check('jpeg sniffed from magic bytes', detectMediaFromBuffer(jpegBytes) === 'image/jpeg')
check('gif sniffed from magic bytes', detectMediaFromBuffer(gifBytes) === 'image/gif')
check('webp sniffed from magic bytes', detectMediaFromBuffer(webpBytes) === 'image/webp')
check('bmp sniffed with header validation', detectMediaFromBuffer(bmpBytes) === 'image/bmp')
check(
  'plain BM text is not mistaken for bmp',
  detectMediaFromBuffer(Buffer.from('BM this is just text, not a bitmap')) === undefined,
)
check(
  'truncated png signature is rejected',
  detectMediaFromBuffer(pngBytes.subarray(0, 4)) === undefined,
)
check(
  'html is sniffed as text/plain',
  detectMedia(Buffer.from('<html><body>not an image</body></html>')) === 'text/plain',
)
check(
  'pdf header is sniffed',
  detectMedia(Buffer.from('%PDF-1.7\n')) === 'application/pdf',
)
check('valid base64 accepted', isValidBase64(PNG_1X1))
check('invalid base64 rejected', !isValidBase64('not base64 at all!'))
check(
  'base64 image magic bytes detected',
  detectMediaFromBase64(PNG_1X1) === 'image/png',
)
check(
  'whitespace-wrapped base64 image magic bytes detected',
  detectMediaFromBase64(`  ${PNG_1X1.slice(0, 20)}\n${PNG_1X1.slice(20)}  `) === 'image/png',
)
check(
  'html base64 is not a supported image',
  detectMediaFromBase64(Buffer.from('<html></html>').toString('base64')) === undefined,
)

// ── API-boundary image validation ──────────────────────────────────────────
const imageMessage = (mediaType: string, data: string) => [
  {
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          type: 'image',
          source: { type: 'base64', media_type: mediaType, data },
        },
      ],
    },
  },
]

let validAccepted = true
try {
  validateImagesForAPI(imageMessage('image/png', PNG_1X1))
} catch {
  validAccepted = false
}
check('API validation accepts a valid PNG block', validAccepted)

let htmlError: unknown
try {
  validateImagesForAPI(
    imageMessage('image/png', Buffer.from('<html></html>').toString('base64')),
  )
} catch (error) {
  htmlError = error
}
check(
  'API validation rejects an HTML payload declared as PNG',
  htmlError instanceof ImageFormatError &&
    htmlError.message.includes('not a valid PNG'),
  htmlError instanceof Error ? htmlError.message : String(htmlError),
)

let mismatchError: unknown
try {
  validateImagesForAPI(imageMessage('image/jpeg', PNG_1X1))
} catch (error) {
  mismatchError = error
}
check(
  'API validation rejects a media type mismatch',
  mismatchError instanceof ImageFormatError &&
    mismatchError.message.includes('declares image/jpeg') &&
    mismatchError.message.includes('image/png'),
  mismatchError instanceof Error ? mismatchError.message : String(mismatchError),
)

let badBase64Error: unknown
try {
  validateImagesForAPI(imageMessage('image/png', '!!!not-base64!!!'))
} catch (error) {
  badBase64Error = error
}
check(
  'API validation rejects invalid base64',
  badBase64Error instanceof ImageFormatError &&
    badBase64Error.message.includes('invalid base64'),
  badBase64Error instanceof Error ? badBase64Error.message : String(badBase64Error),
)

let sizeError: unknown
try {
  const hugeBytes = Buffer.concat([pngBytes, Buffer.alloc(6 * 1024 * 1024)])
  validateImagesForAPI(
    imageMessage('image/png', hugeBytes.toString('base64')),
  )
} catch (error) {
  sizeError = error
}
check(
  'oversized valid PNG still reports ImageSizeError',
  sizeError instanceof ImageSizeError,
  sizeError instanceof Error ? `${sizeError.name}: ${sizeError.message}` : String(sizeError),
)

// ── FileRead image sniffing ────────────────────────────────────────────────
const fakePng = join(root, 'fake.png')
writeFileSync(fakePng, '<html><body>not really a png</body></html>', 'utf8')
let fakeError: unknown
try {
  await readImageWithTokenBudget(fakePng)
} catch (error) {
  fakeError = error
}
check(
  'readImageWithTokenBudget rejects a non-image .png by content',
  fakeError instanceof ImageFormatError &&
    fakeError.message.includes('text/plain') &&
    fakeError.message.includes('fake.png'),
  fakeError instanceof Error ? fakeError.message : String(fakeError),
)

const realPng = join(root, 'real.png')
writeFileSync(realPng, pngBytes)
let validImageOk = false
try {
  const result = await readImageWithTokenBudget(realPng)
  validImageOk = result.type === 'image' && result.file.type === 'image/png'
} catch (error) {
  console.log('  (valid image read failed:', error, ')')
}
check('readImageWithTokenBudget still reads a real PNG', validImageOk)

// ── PDF password detection ─────────────────────────────────────────────────
const minimalPdf = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'latin1',
)
check('unencrypted PDF does not need a password', !needsPassword(minimalPdf))

const publicKeyPdf = Buffer.from(
  '%PDF-1.7\n1 0 obj\n<< /Filter /Adobe.PubSec /R 5 /O <00> /U <00> >>\nendobj\ntrailer\n<< /Encrypt 1 0 R >>\n%%EOF\n',
  'latin1',
)
check('public-key encrypted PDF needs a password', needsPassword(publicKeyPdf))

const validationSalt = Buffer.from('12345678', 'latin1')
const keySalt = Buffer.from('abcdefgh', 'latin1')
const emptyHash = createHash('sha256').update(validationSalt).digest()
const emptyUser = Buffer.concat([emptyHash, validationSalt, keySalt])
const wrongHash = Buffer.from('deadbeef'.repeat(4), 'hex')
const wrongUser = Buffer.concat([wrongHash, validationSalt, keySalt])
const owner = Buffer.alloc(48, 0x11)
const makeR5Pdf = (user: Buffer) =>
  Buffer.from(
    `%PDF-1.7\ntrailer\n<< /Encrypt << /Filter /Standard /V 5 /R 5 /Length 256 /P -4 /O <${owner.toString('hex')}> /U <${user.toString('hex')}> >> >>\n%%EOF\n`,
    'latin1',
  )

const r5EmptyPdf = makeR5Pdf(emptyUser)
check(
  'R5 permissions-only PDF (empty open password) does not need a password',
  !needsPassword(r5EmptyPdf),
)
const r5LockedPdf = makeR5Pdf(wrongUser)
check('R5 PDF with a non-empty open password needs a password', needsPassword(r5LockedPdf))

const malformedEncrypt = Buffer.from(
  '%PDF-1.7\ntrailer\n<< /Encrypt 9 0 R >>\n%%EOF\n',
  'latin1',
)
check(
  'unparseable encryption reference is assumed open',
  !needsPassword(malformedEncrypt),
)

// ── readPDF integration ────────────────────────────────────────────────────
const plainPdfPath = join(root, 'plain.pdf')
writeFileSync(plainPdfPath, minimalPdf)
const plainRead = await readPDF(plainPdfPath)
check(
  'readPDF succeeds for an unencrypted PDF',
  plainRead.success && plainRead.data.type === 'pdf',
)

const lockedPdfPath = join(root, 'locked.pdf')
writeFileSync(lockedPdfPath, r5LockedPdf)
const lockedRead = await readPDF(lockedPdfPath)
check(
  'readPDF rejects a password-protected PDF with password_protected',
  !lockedRead.success &&
    lockedRead.error.reason === 'password_protected' &&
    lockedRead.error.message.includes('password-protected'),
  !lockedRead.success ? lockedRead.error.reason : 'success',
)

const emptyPasswordPdfPath = join(root, 'permissions-only.pdf')
writeFileSync(emptyPasswordPdfPath, r5EmptyPdf)
const emptyPasswordRead = await readPDF(emptyPasswordPdfPath)
check(
  'readPDF accepts an empty-open-password encrypted PDF',
  emptyPasswordRead.success,
)

const fakePdfPath = join(root, 'fake.pdf')
writeFileSync(fakePdfPath, '<html>not a pdf</html>')
const fakePdfRead = await readPDF(fakePdfPath)
check(
  'readPDF still rejects a non-PDF renamed .pdf',
  !fakePdfRead.success && fakePdfRead.error.reason === 'corrupted',
  !fakePdfRead.success ? fakePdfRead.error.reason : 'success',
)

// ── MCP ui:// filtering ────────────────────────────────────────────────────
const config: ScopedMcpServerConfig = {
  type: 'sdk',
  name: 'ui-test-server',
  scope: 'user',
}
const mockClient = {
  type: 'connected',
  name: 'ui-test-server',
  capabilities: { resources: {} },
  config,
  cleanup: async () => {},
  client: {
    request: async () => ({
      resources: [
        { uri: 'ui://app/view', name: 'App View', mimeType: 'text/html' },
        { uri: 'file:///docs/readme.md', name: 'Readme', mimeType: 'text/markdown' },
        { uri: 'skill://demo/SKILL.md', name: 'Skill Doc' },
      ],
    }),
  },
} as unknown as ConnectedMCPServer

const fetched = await fetchResourcesForClient(mockClient)
check(
  'fetchResourcesForClient filters ui:// resources but keeps the rest',
  fetched.length === 2 &&
    fetched.every(resource => !resource.uri.startsWith('ui://')) &&
    fetched.some(resource => resource.uri === 'file:///docs/readme.md') &&
    fetched.some(resource => resource.server === 'ui-test-server'),
  fetched.map(resource => resource.uri).join(', '),
)

const mockContext = {
  options: { mcpClients: [mockClient] },
  abortController: new AbortController(),
} as unknown as ToolUseContext
const listed = await ListMcpResourcesTool.call(
  {},
  mockContext,
  undefined,
  undefined as never,
)
check(
  'ListMcpResourcesTool never returns ui:// resources',
  listed.data.length === 2 &&
    listed.data.every(resource => !resource.uri.startsWith('ui://')),
  listed.data.map(resource => resource.uri).join(', '),
)

rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
