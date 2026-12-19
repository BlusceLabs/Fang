#!/usr/bin/env bun
/**
 * Self-checks for the PTY query responder (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-pty-query-responder.ts
 */
import { PtyQueryResponder } from '../src/utils/shell/ptyQueryResponder.js'

let failures = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const text = (data: Uint8Array): string => new TextDecoder().decode(data)

// --- plain data passes through ---------------------------------------------
{
  const responder = new PtyQueryResponder()
  const input = bytes('hello world\n')
  const { output, response } = responder.process(input)
  check('plain data is returned unchanged', output === input)
  check('plain data produces no response', response.length === 0)
}

// --- exact queries ------------------------------------------------------------
{
  const responder = new PtyQueryResponder()
  const { output, response } = responder.process(bytes('before\x1b[5nafter'))
  check('a device status query is stripped', text(output) === 'beforeafter')
  check('a device status query is answered', text(response) === '\x1b[0n')
}

{
  const responder = new PtyQueryResponder(40, 120)
  const { output, response } = responder.process(bytes('\x1b[18t'))
  check('a window-size query reports the dimensions', text(response) === '\x1b[8;40;120t')
  check('the window-size query is stripped', output.length === 0)
}

{
  const responder = new PtyQueryResponder()
  const { response } = responder.process(bytes('\x1b[6n'))
  check('a cursor-position query reports home', text(response) === '\x1b[1;1R')
}

// --- colors and unknown sequences pass through --------------------------------
{
  const responder = new PtyQueryResponder()
  const colored = bytes('\x1b[31mred\x1b[0m')
  const { output, response } = responder.process(colored)
  check('SGR colors pass through', text(output) === '\x1b[31mred\x1b[0m')
  check('SGR colors produce no response', response.length === 0)
}

// --- DEC private-mode queries -------------------------------------------------
{
  const responder = new PtyQueryResponder()
  const { output, response } = responder.process(bytes('\x1b[?2026$p'))
  check('a DEC mode query is answered as unrecognized', text(response) === '\x1b[?2026;0$y')
  check('a DEC mode query is stripped', output.length === 0)
}

{
  const responder = new PtyQueryResponder()
  const tooLong = `\x1b[?${'1'.repeat(11)}$p`
  const { output } = responder.process(bytes(tooLong))
  check('an over-long mode is passed through', text(output) === tooLong)
}

{
  const responder = new PtyQueryResponder()
  const nonNumeric = '\x1b[?abc$p'
  const { output } = responder.process(bytes(nonNumeric))
  check('a non-numeric mode is passed through', text(output) === nonNumeric)
}

// --- split across chunks ------------------------------------------------------
{
  const responder = new PtyQueryResponder()
  const first = responder.process(bytes('x\x1b['))
  check('a partial sequence is held back', text(first.output) === 'x' && first.response.length === 0)
  const second = responder.process(bytes('5n'))
  check('the rest completes the query', second.output.length === 0 && text(second.response) === '\x1b[0n')
}

{
  const responder = new PtyQueryResponder()
  const first = responder.process(bytes('\x1b'))
  const second = responder.process(bytes('[6n'))
  check('a split cursor query is answered', text(first.output) + text(second.output) === '' && text(second.response) === '\x1b[1;1R')
}

// --- flush ----------------------------------------------------------------------
{
  const responder = new PtyQueryResponder()
  responder.process(bytes('\x1b[3'))
  check('flush returns the trailing partial sequence', text(responder.flush()) === '\x1b[3')
  check('flush empties the pending state', responder.flush().length === 0)
}

// --- a fresh ESC aborts the partial sequence -------------------------------------
{
  const responder = new PtyQueryResponder()
  const { output, response } = responder.process(bytes('\x1b[3\x1b[5n'))
  check('the aborted partial sequence is flushed', text(output) === '\x1b[3')
  check('the new query is still answered', text(response) === '\x1b[0n')
}

// --- high bytes are not mangled ---------------------------------------------------
{
  const responder = new PtyQueryResponder()
  const emoji = bytes('🐱')
  const { output } = responder.process(emoji)
  check('multi-byte UTF-8 passes through', text(output) === '🐱')
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
