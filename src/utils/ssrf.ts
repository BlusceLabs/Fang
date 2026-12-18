/**
 * SSRF address helpers: the always-blocked cloud-metadata floor and the
 * address normalization every check must share.
 *
 * The floor applies regardless of any "allow private URLs" opt-out: a user
 * flag may permit their own LAN, never the cloud metadata services that hand
 * out credentials. Resolvers and URL parsers deliver the same target in
 * several spellings (IPv4-mapped `::ffff:a9fe:a9fe`, IPv4-translated, NAT64,
 * 6to4, Teredo), so each address is unwrapped into every IPv4 reading it
 * carries before the verdict.
 */
import { isIP } from 'net'

/** Cloud metadata / credential endpoints. */
const METADATA_IPV4 = [
  '169.254.169.254', // AWS/GCP/Azure/DO/Oracle metadata
  '169.254.170.2', // AWS ECS task metadata (task IAM creds)
  '169.254.169.253', // Azure IMDS wire server
  '100.100.100.200', // Alibaba Cloud metadata
]
const METADATA_IPV6 = ['fd00:ec2::254'] // AWS metadata (IPv6)

/** Cloud metadata hostnames, blocked regardless of DNS or config. */
const METADATA_HOSTNAMES = new Set(['metadata.google.internal', 'metadata.goog'])

/** Entire link-local range: no legitimate agent target. */
const LINK_LOCAL = [169, 254]

function ipv4Bytes(address: string): number[] | null {
  const parts = address.split('.')
  if (parts.length !== 4) return null
  const bytes = parts.map(Number)
  return bytes.every(
    (byte, index) =>
      Number.isInteger(byte) &&
      byte >= 0 &&
      byte <= 255 &&
      String(byte) === parts[index]!.trim(),
  )
    ? bytes
    : null
}

/** Expand an IPv6 literal to its 16 bytes, or null when it does not parse. */
export function ipv6Bytes(address: string): number[] | null {
  const raw = address.toLowerCase().split('%')[0]!
  const halves = raw.split('::')
  if (halves.length > 2) return null
  const parse = (part: string): number[] | null => {
    if (!part) return []
    const groups = part.split(':')
    const bytes: number[] = []
    for (let index = 0; index < groups.length; index++) {
      const group = groups[index]!
      if (group.includes('.')) {
        // An embedded dotted IPv4 must be the last group.
        if (index !== groups.length - 1) return null
        const v4 = ipv4Bytes(group)
        if (!v4) return null
        bytes.push(...v4)
        continue
      }
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null
      const value = parseInt(group, 16)
      bytes.push(value >> 8, value & 0xff)
    }
    return bytes
  }
  const head = parse(halves[0] ?? '')
  const tail = halves.length === 2 ? parse(halves[1] ?? '') : []
  if (!head || !tail) return null
  const fill = 16 - head.length - tail.length
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null
  return [...head, ...Array<number>(fill).fill(0), ...tail]
}

function isPrefix(bytes: number[], prefix: number[]): boolean {
  return prefix.every((byte, index) => bytes[index] === byte)
}

/**
 * Every IPv4 address an address stands for: itself for IPv4, and for IPv6 the
 * embedded address of the IPv4-mapped, IPv4-translated, NAT64 (well-known and
 * RFC 8215), 6to4, IPv4-compatible and Teredo wrappers.
 */
export function ipv4Readings(address: string): number[][] {
  const literal = address.replace(/^\[|\]$/g, '')
  const family = isIP(literal)
  if (family === 4) {
    const bytes = ipv4Bytes(literal)
    return bytes ? [bytes] : []
  }
  if (family !== 6) return []
  const bytes = ipv6Bytes(literal)
  if (!bytes) return []
  const readings: number[][] = []
  const last4 = bytes.slice(12)
  const push = (value: number[] | null): void => {
    if (value) readings.push(value)
  }
  if (isPrefix(bytes, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff])) {
    push(last4) // ::ffff:a.b.c.d (IPv4-mapped)
  }
  if (isPrefix(bytes, [0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0])) {
    push(last4) // ::ffff:0:a.b.c.d (IPv4-translated, RFC 2765)
  }
  if (isPrefix(bytes, [0x00, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0])) {
    push(last4) // 64:ff9b::a.b.c.d (NAT64 well-known prefix, RFC 6052)
  }
  if (isPrefix(bytes, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])) {
    push(last4) // ::a.b.c.d (IPv4-compatible)
  }
  if (isPrefix(bytes, [0x20, 0x02])) {
    push(bytes.slice(2, 6)) // 2002:aabb:ccdd:: (6to4)
  }
  if (isPrefix(bytes, [0x20, 0x01, 0x00, 0x00])) {
    push(bytes.slice(4, 8)) // Teredo server
    push(last4.map(byte => byte ^ 0xff)) // Teredo client (obfuscated)
  }
  return readings
}

function isMetadataIPv4(bytes: number[]): boolean {
  const dotted = bytes.join('.')
  return METADATA_IPV4.includes(dotted)
}

function isLinkLocalIPv4(bytes: number[]): boolean {
  return bytes[0] === LINK_LOCAL[0] && bytes[1] === LINK_LOCAL[1]
}

/**
 * True when `address` targets cloud metadata or the link-local range in any
 * wrapped form. Never disabled by a private-URL opt-out.
 */
export function isAlwaysBlockedAddress(address: string): boolean {
  const literal = address.replace(/^\[|\]$/g, '')
  if (isIP(literal) === 0) return false
  if (METADATA_IPV6.includes(literal.toLowerCase())) return true
  const readings = ipv4Readings(literal)
  if (isIP(literal) === 6) {
    // Link-local IPv6 (fe80::/10) is never a legitimate target either.
    const bytes = ipv6Bytes(literal)
    if (bytes && bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true
  }
  return readings.some(
    reading => isMetadataIPv4(reading) || isLinkLocalIPv4(reading),
  )
}

/** True for a cloud metadata hostname, whatever DNS would answer. */
export function isMetadataHostname(hostname: string): boolean {
  return METADATA_HOSTNAMES.has(normalizeHostname(hostname))
}

const IDNA_DOTS = /[\u3002\uff0e\uff61]/g

/**
 * The host as a WHATWG client dials it: brackets stripped, lowercase, a
 * trailing dot dropped, and IDNA dot variants (`。．｡`) read as `.` so
 * `169.254.169.254。` cannot slip past a literal comparison.
 */
export function normalizeHostname(hostname: string | null | undefined): string {
  return (hostname ?? '')
    .trim()
    .toLowerCase()
    .replace(IDNA_DOTS, '.')
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
}
