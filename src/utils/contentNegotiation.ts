/**
 * Content negotiation for text/markdown versus text/html.
 *
 * Used where the same URL can answer with either representation: a client
 * that ranks Markdown above HTML gets the Markdown version, and everything
 * else gets HTML. Quality values are compared per RFC 9110: the most
 * specific matching range sets a type's quality, and a tie goes to HTML.
 */

type Range = { type: string; q: number }

function parseAccept(accept: string): Range[] {
  return accept.split(',').map(part => {
    const [type = '', ...params] = part.trim().toLowerCase().split(';')
    const q = params
      .map(param => param.trim())
      .find(param => param.startsWith('q='))
    const parsed = q ? Number(q.slice(2)) : 1
    const quality = Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 1
    return { type: type.trim(), q: quality }
  })
}

/**
 * True when the Accept header ranks text/markdown strictly above text/html.
 * Ties, a missing header, or neither type listed go to HTML.
 */
export function prefersMarkdown(accept: string | null | undefined): boolean {
  if (!accept) return false
  const ranges = parseAccept(accept)

  // The most specific matching range sets a type's quality.
  const quality = (type: string): number => {
    const family = `${type.split('/')[0]}/*`
    return (
      ranges.find(range => range.type === type)?.q ??
      ranges.find(range => range.type === family)?.q ??
      ranges.find(range => range.type === '*/*')?.q ??
      0
    )
  }

  return quality('text/markdown') > quality('text/html')
}
