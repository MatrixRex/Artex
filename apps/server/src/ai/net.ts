/** Downloading what a provider's answer points at. A result must be https on a public address, or be on the
 *  connection's own server; the connection's key goes to its own server only. */
import dns from 'node:dns'
import net from 'node:net'
import { Agent, fetch } from 'undici'
import { ProviderError, StoppedError, stopSignal } from './run.ts'

const MAX_BYTES = 500 * 1024 * 1024

const blocked = new net.BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(address, bits, 'ipv4')
for (const [address, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]] as const)
  blocked.addSubnet(address, bits, 'ipv6')

export const isPrivate = (ip: string) => blocked.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4')

// Checked where the connection is made, so a name cannot resolve to one address for the check and another for the call.
const guarded = new Agent({
  connect: {
    lookup(host, options, done) {
      dns.lookup(host, { ...options, all: true }, (err, list) => {
        if (err) return done(err, '', 4)
        const bad = list.find((a) => isPrivate(a.address))
        if (bad) return done(new Error(`${host} is a private address`), '', 4)
        if ((options as { all?: boolean }).all) (done as unknown as (e: null, l: dns.LookupAddress[]) => void)(null, list)
        else done(null, list[0]!.address, list[0]!.family)
      })
    },
  },
})

/** The bytes at `url`. `own`: the connection's server and the headers that go to it alone. `what`: what the bytes are,
 *  for the messages. */
export async function download(url: string, own: { origin: string; headers: Record<string, string> } | null, o: { max?: number; what?: string } = {}): Promise<Buffer> {
  const { max = MAX_BYTES, what = 'result' } = o
  const stop = stopSignal()
  let target: URL
  try {
    target = new URL(url)
  } catch {
    throw new ProviderError(`The ${what} is not an address`, 400)
  }
  for (let hop = 0; hop < 5; hop++) {
    const mine = !!own && target.origin === own.origin
    const host = target.hostname.replace(/^\[|\]$/g, '')
    if (!mine && (target.protocol !== 'https:' || (net.isIP(host) && isPrivate(host)) || target.username || target.password))
      throw new ProviderError(`The ${what} address was refused (not https, or a private address): ${target.host}`, 400)
    const timeout = AbortSignal.timeout(10 * 60_000)
    let res
    try {
      res = await fetch(target, {
        redirect: 'manual',
        headers: mine ? own.headers : {},
        signal: stop ? AbortSignal.any([stop, timeout]) : timeout,
        ...(mine ? {} : { dispatcher: guarded }),
      })
    } catch (e) {
      if (stop?.aborted) throw new StoppedError()
      const x = e as Error & { cause?: { message?: string } }
      const why = x.cause?.message || x.message
      throw new ProviderError(`Could not download the ${what}: ${why}`, /private address/.test(why) ? 400 : 0)
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      await res.body?.cancel()
      if (!location) break
      target = new URL(location, target)
      continue
    }
    if (!res.ok) throw new ProviderError(`Could not download the ${what} (HTTP ${res.status})`, res.status)
    const parts: Uint8Array[] = []
    let size = 0
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length
      if (size > max) throw new ProviderError(`The ${what} is too large`, 400)
      parts.push(chunk)
    }
    return Buffer.concat(parts)
  }
  throw new ProviderError(`The ${what} address redirected too often`, 400)
}
