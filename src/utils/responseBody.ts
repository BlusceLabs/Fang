/**
 * Read a fetch Response body while enforcing a byte cap.
 *
 * Providers cap response sizes before decoding so a hostile or broken server
 * cannot exhaust memory. The declared Content-Length is checked first, then
 * the stream is read chunk by chunk.
 */
export async function readBoundedResponseBody(
  response: Response,
  maximumBytes: number,
  label = 'Response',
): Promise<Buffer> {
  const contentLength = response.headers.get('content-length')
  const declared =
    contentLength === null ? undefined : Number.parseInt(contentLength, 10)
  if (
    declared !== undefined &&
    Number.isSafeInteger(declared) &&
    declared > maximumBytes
  ) {
    throw new Error(`${label} exceeded ${maximumBytes} bytes`)
  }
  if (!response.body) {
    return Buffer.from(await response.arrayBuffer())
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      size += value.byteLength
      if (size > maximumBytes) {
        throw new Error(`${label} exceeded ${maximumBytes} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk)))
}
