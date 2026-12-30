/** Any JSON API: the calls, the job polling and where the results are come from the connection's settings (HttpConfig).
 *  Nothing here is about one vendor. */
import { Agent, fetch } from 'undici'
import type { Entry, HttpCall, HttpConfig } from '@studio/core'
import type { AiDriver } from '../driver.ts'
import { all, at, fill, fillBody, type Inputs } from '../mapping.ts'
import { download } from '../net.ts'
import { fromSettings, probe } from '../probe.ts'
import { entryKey, resolveValue } from '../registry.ts'
import { ProviderError, StoppedError, stopSignal } from '../run.ts'
import { RAW, refsOf, templated, uses } from '../templated.ts'

const agent = new Agent({ headersTimeout: 15 * 60_000, bodyTimeout: 15 * 60_000 })

const configOf = (e: Entry) => e.config as unknown as HttpConfig

/** The headers of a call to the connection's server, with its key. */
function headers(e: Entry) {
  const c = configOf(e)
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(c.headers ?? {})) out[name] = resolveValue(e, 'header', name, value)
  const key = entryKey(e)
  if (key) {
    const auth = c.auth ?? { header: 'Authorization', value: 'Bearer {key}' }
    out[auth.header] = fill(auth.value, { key })
  }
  return out
}

/** `route` below the server address; an address elsewhere is refused, as the key goes with the call. */
function target(e: Entry, route: string) {
  const base = configOf(e).baseUrl
  const url = /^https?:\/\//i.test(route) ? new URL(route) : new URL(`${base}/${route.replace(/^\/+/, '')}`)
  if (url.origin !== new URL(base).origin) throw new ProviderError(`${e.name}: the call would leave its server (to ${url.host}); nothing was sent`, 400)
  return url
}

async function request(e: Entry, method: 'GET' | 'POST', route: string, body?: unknown): Promise<unknown> {
  const stop = stopSignal()
  if (stop?.aborted) throw new StoppedError()
  const timeout = AbortSignal.timeout(15 * 60_000)
  let url = target(e, route)
  let res
  for (let hop = 0; ; hop++) {
    try {
      res = await fetch(url, {
        method,
        headers: { ...headers(e), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        dispatcher: agent,
        signal: stop ? AbortSignal.any([stop, timeout]) : timeout,
      })
    } catch (err) {
      if (stop?.aborted) throw new StoppedError()
      const x = err as Error & { cause?: { message?: string } }
      throw new ProviderError(`Cannot reach ${e.name}: ${x.cause?.message || x.message}`)
    }
    if (res.status < 300 || res.status >= 400) break
    const location = res.headers.get('location')
    await res.body?.cancel()
    const next = location ? new URL(location, url) : null
    const keepsBody = method === 'GET' || res.status === 307 || res.status === 308
    if (!next || hop >= 3 || !keepsBody || next.origin !== url.origin)
      throw new ProviderError(`${e.name} redirected the call away from its server address${next ? ` (to ${next.host})` : ''}; nothing was sent there`, 400)
    url = next
  }
  const text = await res.text().catch((err) => {
    if (stop?.aborted) throw new StoppedError()
    throw new ProviderError(`Lost the response from ${e.name}: ${(err as Error).message}`)
  })
  if (!res.ok) throw new ProviderError(`${e.name}: HTTP ${res.status}: ${text.slice(0, 500)}`, res.status, Number(res.headers.get('retry-after')) || 0)
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ProviderError(`Bad response from ${e.name}: ${text.slice(0, 300)}`, res.status)
  }
}

/** A path with {model} and {job}; a job that is itself an address is used as it is. */
const route = (path: string, values: Record<string, string>) =>
  path === '{job}' ? values.job! : fill(path, { model: encodeURIComponent(values.model ?? ''), job: encodeURIComponent(values.job ?? '') })

const driver = templated({
  async send(e, call, inputs: Inputs) {
    const c = call as HttpCall
    const method = c.method ?? 'POST'
    const body = method === 'POST' && c.body !== undefined ? fillBody(c.body, inputs, RAW) : undefined
    const got = await request(e, method, route(c.path, inputs.values), body)
    const said = c.error ? at(got, c.error) : undefined
    if (said) throw new ProviderError(`${e.name}: ${String(said).slice(0, 500)}`, 400)
    return got
  },
  poll: (e, call, inputs) => request(e, 'GET', route((call as HttpCall).poll!.path, inputs.values)),
  download: (e, url) => download(url, { origin: new URL(configOf(e).baseUrl).origin, headers: headers(e) }),
})

async function listModels(e: Entry) {
  const m = configOf(e).models
  if (!m) return []
  const got = await request(e, 'GET', m.path)
  return all(got, m.list)
    .flatMap((x) => (Array.isArray(x) ? x : [x]))
    .map((x) => String((m.id ? at(x, m.id) : x) ?? ''))
    .map((x) => (m.strip && x.startsWith(m.strip) ? x.slice(m.strip.length) : x))
    .filter(Boolean)
    .slice(0, 500)
}

/** The model list and the key check, when the connection has them. With `spend`, also one small real call per kind. */
async function test(e: Entry, spend = false) {
  const c = configOf(e)
  const available = await listModels(e)
  if (c.check) await request(e, 'GET', c.check.path)
  const sees = refsOf(e, 'ask') > 0
  const set = fromSettings(e, {
    calls: { text: !!c.ask, image: !!c.image, model3d: !!c.model3d },
    sees,
    refs: refsOf(e, 'image'),
    uses: (name) => uses(c.ask, name) || uses(c.image, name),
    available,
  })
  if (!set.kinds.length) throw new ProviderError('Name a model and set up its call, then test again', 400)
  if (!spend) {
    const checked = c.models || c.check ? 'Connected' : 'Saved. It has no model list or check call, so nothing was checked'
    return { detail: [checked, ...set.said].join('. '), available, caps: set.caps, kinds: set.kinds }
  }
  const { kinds, said } = await probe(e, set.caps, {
    sees,
    ...(c.ask ? { ask: (model, req) => driver.ask(e, model, req) } : {}),
    ...(c.image ? { image: (model, req) => driver.image(e, model, req) } : {}),
  })
  const threeD = e.models.find((m) => m.kind === 'model3d')
  if (c.model3d && threeD) {
    try {
      // With a free check, no model is made (it would be paid for).
      if (!c.check) await driver.model3d(e, threeD.id, { prompt: 'a plain cube', images: [] })
      kinds.push('model3d')
      said.push(c.check ? '3D: the server accepts the key; no model was made' : '3D works')
    } catch (err) {
      if (err instanceof StoppedError) throw err
      said.push(`3D failed: ${(err as Error).message}`)
    }
  }
  if (!kinds.length) throw new ProviderError(said.join('. '), 400)
  return { detail: said.join('. '), available, caps: set.caps, kinds }
}

export const http: AiDriver = { ...driver, test }
