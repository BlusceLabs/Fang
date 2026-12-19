/**
 * Answer a bounded set of blocking terminal queries from PTY subprocesses.
 *
 * Programs running inside a PTY sometimes probe their "terminal" with ANSI
 * queries - device status reports (`ESC[5n`), window-size queries
 * (`ESC[18t`), cursor position reports (`ESC[6n`), or DEC private-mode
 * queries (`ESC[?<mode>$p`). A real terminal emulator answers these on
 * stdin; with no emulator on the master side the subprocess either blocks
 * forever waiting for a reply or the raw query bytes leak into the captured
 * output as garbage.
 *
 * `PtyQueryResponder` is a byte-level state machine that scans PTY output
 * for the handled queries (split across read chunks included), strips them
 * from the output stream, and produces the bounded responses to write back.
 * Everything else - colors, other escape sequences, partial UTF-8 - passes
 * through untouched.
 *
 * Ported from NousResearch/hermes-agent (terminal_backends/pty_query_responder.py),
 * itself a port of openai/codex#41436 (`terminal_queries.rs`). On Windows,
 * ConPTY is a real console host that answers queries itself.
 */

const ESC = 0x1b

/** DEC private-mode queries carry a numeric mode of bounded length. */
const MAX_MODE_DIGITS = 10
/** Longest handled sequence: ESC [ ? <digits> $ p */
const MAX_QUERY_BYTES = MAX_MODE_DIGITS + 5

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false
  return prefix.every((value, index) => bytes[index] === value)
}

function toAscii(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes)
}

function allDigits(bytes: Uint8Array): boolean {
  return bytes.length > 0 && [...bytes].every(b => b >= 0x30 && b <= 0x39)
}

export class PtyQueryResponder {
  private readonly queryResponses: ReadonlyArray<readonly [string, string]>
  private pending: number[] = []

  constructor(rows = 24, cols = 80) {
    // Exact-match queries and their responses. The window size reports the
    // PTY's actual text area; the cursor position reports home - there is no
    // screen to emulate, a bounded answer just unblocks the subprocess.
    this.queryResponses = [
      // Device status report: terminal operating normally.
      ['\x1b[5n', '\x1b[0n'],
      // Window-size query.
      ['\x1b[18t', `\x1b[8;${rows};${cols}t`],
      // Cursor-position report: row 1, column 1.
      ['\x1b[6n', '\x1b[1;1R'],
    ]
  }

  /** Scan a chunk; return the output to keep and the bytes to write back. */
  process(data: Uint8Array): { output: Uint8Array; response: Uint8Array } {
    if (this.pending.length === 0 && !data.includes(ESC)) {
      return { output: data, response: new Uint8Array(0) }
    }

    const output: number[] = []
    const response: number[] = []
    const pending = this.pending

    for (const byte of data) {
      if (pending.length === 0 && byte !== ESC) {
        output.push(byte)
        continue
      }

      if (byte === ESC) {
        // A fresh ESC aborts any partial sequence - flush it through.
        output.push(...pending)
        pending.length = 0
      }
      pending.push(byte)

      if (
        pending.length === 1 ||
        (pending.length === 2 && pending[1] === 0x5b) ||
        (pending[1] === 0x5b &&
          !(byte >= 0x40 && byte <= 0x7e) &&
          pending.length < MAX_QUERY_BYTES)
      ) {
        // Still accumulating a possible query.
        continue
      }

      const sequence = Uint8Array.from(pending)
      const text = toAscii(sequence)
      const matched = this.queryResponses.find(([query]) => query === text)
      if (matched) {
        response.push(...Uint8Array.from(matched[1], c => c.charCodeAt(0)))
      } else {
        const mode = sequence.slice(3, -2)
        if (
          startsWith(sequence, [0x1b, 0x5b, 0x3f]) &&
          sequence.at(-2) === 0x24 &&
          sequence.at(-1) === 0x70 &&
          mode.length > 0 &&
          mode.length <= MAX_MODE_DIGITS &&
          allDigits(mode)
        ) {
          // DEC private-mode query: report the mode as unrecognized.
          response.push(
            ...[...Uint8Array.from('\x1b[?', c => c.charCodeAt(0))],
            ...mode,
            ...[...Uint8Array.from(';0$y', c => c.charCodeAt(0))],
          )
        } else {
          // Not a handled query - pass the sequence through.
          output.push(...pending)
        }
      }
      pending.length = 0
    }

    return { output: Uint8Array.from(output), response: Uint8Array.from(response) }
  }

  /** Return any incomplete trailing sequence held back by the scanner. */
  flush(): Uint8Array {
    const tail = Uint8Array.from(this.pending)
    this.pending.length = 0
    return tail
  }
}
