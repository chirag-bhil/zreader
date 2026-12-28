import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/* Server-side fetches must never reach loopback/private/link-local targets —
   a malicious OPDS catalog, WebDAV share or track URL could otherwise poke
   internal services (127.0.0.1 admin panels, 169.254.169.254 cloud metadata,
   LAN hosts) through the app's proxy. Redirects are followed manually so
   every hop is re-validated (DNS rebinding safe). */

const PRIVATE_IPV4: Array<[number, number]> = [
  [0x00000000, 0x00ffffff], // 0.0.0.0/8 "this network"
  [0x0a000000, 0x0affffff], // 10.0.0.0/8
  [0x7f000000, 0x7fffffff], // 127.0.0.0/8 loopback
  [0xa9fe0000, 0xa9feffff], // 169.254.0.0/16 link-local
  [0xac100000, 0xac1fffff], // 172.16.0.0/12
  [0xc0a80000, 0xc0a8ffff], // 192.168.0.0/16
  [0xffffffff, 0xffffffff], // 255.255.255.255
]

const ipv4ToInt = (ip: string): number => {
  const [a = 0, b = 0, c = 0, d = 0] = ip.split('.').map(Number)
  return (((a << 24) | (b << 16) | (c << 8) | d) >>> 0)
}

export const isBlockedIpv4 = (ip: string): boolean => {
  const n = ipv4ToInt(ip)
  return PRIVATE_IPV4.some(([lo, hi]) => n >= lo && n <= hi)
}

const isBlockedIpv6 = (ip: string): boolean => {
  const lower = ip.toLowerCase()
  if (lower === '::' || lower === '::1') return true
  // IPv4-mapped (::ffff:a.b.c.d) — check the embedded address
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isBlockedIpv4(mapped[1]!)
  // fc00::/7 (unique local) and fe80::/10 (link-local)
  const firstGroup = lower.split(':')[0] ?? ''
  const v = parseInt(firstGroup || '0', 16)
  if ((v & 0xfe00) === 0xfc00) return true
  if ((v & 0xffc0) === 0xfe80) return true
  return false
}

const isBlockedAddress = (address: string): boolean => {
  const kind = isIP(address)
  if (kind === 4) return isBlockedIpv4(address)
  if (kind === 6) return isBlockedIpv6(address)
  return false
}

const BLOCKED_ERR = 'Blocked address'

/** throw unless url's host resolves to public addresses only */
async function assertPublicUrl(url: URL): Promise<void> {
  const host = url.hostname
  const literal = isIP(host)
  if (literal === 4) {
    if (isBlockedIpv4(host)) throw new Error(`${BLOCKED_ERR}: ${host}`)
    return
  }
  if (literal === 6) {
    if (isBlockedIpv6(host)) throw new Error(`${BLOCKED_ERR}: ${host}`)
    return
  }
  try {
    const addrs = await lookup(host, { all: true })
    for (const a of addrs) {
      if (isBlockedAddress(a.address)) throw new Error(`${BLOCKED_ERR}: ${host}`)
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith(BLOCKED_ERR)) throw err
    // DNS failure is the fetch's problem, not ours
  }
}

const MAX_REDIRECTS = 5

/** fetch() that refuses private/loopback targets and re-validates every
 *  redirect hop. Extra undici options (dispatcher) pass through. */
export async function safeFetch(
  url: string | URL,
  init: Omit<RequestInit, 'dispatcher'> & { dispatcher?: unknown } = {},
): Promise<Response> {
  let current = new URL(url)
  for (let hops = 0; ; hops++) {
    await assertPublicUrl(current)
    // cast: undici's own Agent type (v8) and the node fetch RequestInit's
    // Dispatcher (undici-types 7.x) are nominally incompatible, though
    // interoperable at runtime
    const res = await fetch(current, { ...init, redirect: 'manual' } as RequestInit)
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      if (hops >= MAX_REDIRECTS) throw new Error('Too many redirects')
      current = new URL(location, current)
      continue
    }
    return res
  }
}
