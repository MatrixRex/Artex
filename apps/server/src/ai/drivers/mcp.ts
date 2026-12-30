/** Any MCP server, over stdio or HTTP (McpConfig): connections call its tools for jobs, and chat agents may use them.
 *  Nothing here is about one server. */
import type { ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  Client, ReadBuffer, serializeMessage, StreamableHTTPClientTransport, UnauthorizedError,
  type JSONRPCMessage, type OAuthClientProvider, type Transport,
} from '@modelcontextprotocol/client'
import type { Entry, McpCall, McpConfig, McpTool } from '@studio/core'
import type { AiDriver } from '../driver.ts'
import { fillBody, type Inputs } from '../mapping.ts'
import { download } from '../net.ts'
import { fromSettings, probe } from '../probe.ts'
import { entryKey, getEntry, onEntryChange, resolveArgs, resolveValue } from '../registry.ts'
import { ProviderError, StoppedError, stopSignal } from '../run.ts'
import { getSecret, keychainAvailable, redact, setSecret } from '../secrets.ts'
import { childEnv, findProgram, startProgram, stopProgram } from '../spawn.ts'
import { RAW, refsOf, settingsOf, templated, uses } from '../templated.ts'

const IDLE_MS = 5 * 60_000

const configOf = (e: Entry) => e.config as unknown as McpConfig

/** A server program, spoken to on its stdin and stdout. */
class Stdio implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void
  said = ''
  private child?: ChildProcess
  private buffer = new ReadBuffer()
  private folder = ''

  constructor(private readonly e: Entry) {}

  async start() {
    const c = configOf(this.e)
    const set = Object.fromEntries(Object.entries(c.env ?? {}).map(([k, v]) => [k, resolveValue(this.e, 'env', k, v)]))
    const program = findProgram(c.command!)
    this.folder = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-cli-'))
    const child = startProgram(program, resolveArgs(this.e, c.args ?? []), { cwd: this.folder, env: childEnv(c.passEnv, set) })
    this.child = child
    child.stdin!.on('error', () => {})
    child.stderr!.on('data', (chunk: Buffer) => (this.said = (this.said + chunk.toString('utf8')).slice(-600)))
    child.stdout!.on('data', (chunk: Buffer) => {
      try {
        this.buffer.append(chunk)
        for (let m = this.buffer.readMessage(); m; m = this.buffer.readMessage()) this.onmessage?.(m)
      } catch (err) {
        this.onerror?.(err as Error)
        void this.close()
      }
    })
    child.on('close', () => {
      this.remove()
      this.onclose?.()
    })
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve())
      child.once('error', (err) => reject(new Error(`Could not start ${program.file}: ${err.message}`)))
    })
  }

  private remove() {
    try {
      if (this.folder) fs.rmSync(this.folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      console.warn('[ai] a temporary folder is still in use and was left behind')
    }
  }

  async send(message: JSONRPCMessage) {
    this.child?.stdin!.write(serializeMessage(message))
  }

  async close() {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const gone = new Promise((r) => child.once('close', r))
    stopProgram(child)
    await Promise.race([gone, new Promise((r) => setTimeout(r, 3000).unref())])
  }
}

// -- sign-in (OAuth) ------------------------------------------------------------

/** Tokens and client registration are kept with the keys; without a keychain, until Artex closes. */
const memory = new Map<string, string>()
const kept = (id: string) => {
  const value = getSecret(id) || memory.get(id)
  return value ? (JSON.parse(value) as any) : undefined
}
const keep = (id: string, value: unknown) => {
  const text = value === undefined ? '' : JSON.stringify(value)
  if (keychainAvailable()) setSecret(id, text)
  else if (text) memory.set(id, text)
  else memory.delete(id)
}

interface Auth extends OAuthClientProvider {
  /** Where the user signs in, once the server asked for it. */
  url?: URL
  value: string
}

function authOf(e: Entry, redirect: string): Auth {
  let verifier = ''
  const state = crypto.randomBytes(24).toString('hex')
  return {
    value: state,
    get redirectUrl() {
      return redirect
    },
    get clientMetadata() {
      return { client_name: 'Artex', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }
    },
    state: () => state,
    clientInformation: () => kept(`${e.id}/oauth.client`),
    saveClientInformation: (info: unknown) => keep(`${e.id}/oauth.client`, info),
    saveDiscoveryState: (found: unknown) => keep(`${e.id}/oauth.server`, found),
    discoveryState: () => kept(`${e.id}/oauth.server`),
    tokens: () => kept(`${e.id}/oauth.tokens`),
    saveTokens: (tokens: unknown) => keep(`${e.id}/oauth.tokens`, tokens),
    redirectToAuthorization(url: URL) {
      this.url = url
    },
    saveCodeVerifier: (v: string) => void (verifier = v),
    codeVerifier: () => verifier,
  } as Auth
}

const callbackOf = (port: number | string) => `http://127.0.0.1:${port}/api/ai/oauth/callback`

/** Sign-ins under way, by their one-time state. */
const pending = new Map<string, { entry: string; config: string; transport: StreamableHTTPClientTransport; until: number }>()

function httpTransport(e: Entry, auth?: Auth) {
  const c = configOf(e)
  const url = new URL(c.url!)
  const extra = () => {
    const out: Record<string, string> = {}
    for (const [name, value] of Object.entries(c.headers ?? {})) out[name] = resolveValue(e, 'header', name, value)
    const key = entryKey(e)
    if (key && !Object.keys(out).some((n) => n.toLowerCase() === 'authorization')) out.Authorization = `Bearer ${key}`
    return out
  }
  return new StreamableHTTPClientTransport(url, {
    ...(auth ? { authProvider: auth } : {}),
    // The connection's headers go to its own server only, not to a sign-in server elsewhere.
    fetch: (input, init) => {
      if (new URL(String(input)).origin !== url.origin) return fetch(input, init)
      const headers = new Headers(init?.headers)
      for (const [k, v] of Object.entries(extra())) if (!headers.has(k)) headers.set(k, v)
      return fetch(input, { ...init, headers, redirect: 'error' })
    },
  })
}

/** Start a sign-in: the address to open, or '' when the server needs none. */
export async function signIn(id: string, port: number | string): Promise<string> {
  const e = getEntry(id)
  if (!e || e.driver !== 'mcp' || configOf(e).transport !== 'http') throw new Error('Only an MCP server on the web has a sign-in')
  closeMcp(id)
  // A registration names the address it may send back to, which this run's port is part of.
  if (!kept(`${id}/oauth.tokens`)) for (const name of ['client', 'server']) keep(`${id}/oauth.${name}`, undefined)
  const auth = authOf(e, callbackOf(port))
  const transport = httpTransport(e, auth)
  const client = new Client({ name: 'artex', version: '1.0.0' })
  try {
    await client.connect(transport, { timeout: 30_000 })
    await client.close()
    return ''
  } catch (err) {
    if (!(err instanceof UnauthorizedError) || !auth.url) throw new ProviderError(`${e.name}: ${(err as Error).message}`, 400)
  }
  const url = auth.url
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new ProviderError(`${e.name} asked to sign in at an address that is not https`, 400)
  for (const [state, p] of pending) if (p.entry === id || p.until < Date.now()) pending.delete(state)
  pending.set(auth.value, { entry: id, config: JSON.stringify(e.config), transport, until: Date.now() + 10 * 60_000 })
  return url.href
}

/** The sign-in server sent the user back. Only a state this run of Artex made, once, is taken. */
export async function finishSignIn(params: URLSearchParams): Promise<string> {
  const state = params.get('state') ?? ''
  const p = pending.get(state)
  pending.delete(state)
  if (!p || p.until < Date.now()) throw new Error('This sign-in is not one Artex started, or it is over: start it again')
  const e = getEntry(p.entry)
  if (!e || JSON.stringify(e.config) !== p.config) throw new Error('The connection changed while you signed in: start again')
  await p.transport.finishAuth(params)
  closeMcp(e.id)
  return e.name
}

// -- connections ----------------------------------------------------------------

interface Session {
  client: Client
  busy: number
  idle?: NodeJS.Timeout
  /** The end of what the program wrote to stderr. */
  said: () => string
}

const sessions = new Map<string, Promise<Session>>()

export function closeMcp(id: string) {
  const s = sessions.get(id)
  if (!s) return
  sessions.delete(id)
  void s.then((x) => (clearTimeout(x.idle), x.client.close()), () => {})
}
onEntryChange(closeMcp)

export const closeAllMcp = async () => {
  const open = [...sessions.values()]
  sessions.clear()
  await Promise.all(open.map((s) => s.then((x) => (clearTimeout(x.idle), x.client.close()), () => {})))
}

async function open(e: Entry): Promise<Session> {
  const c = configOf(e)
  const web = c.transport === 'http'
  const stdio = web ? null : new Stdio(e)
  const signedIn = web && !!kept(`${e.id}/oauth.tokens`)
  const transport = stdio ?? httpTransport(e, signedIn ? authOf(e, callbackOf(process.env.ASSET_STUDIO_PORT || 5360)) : undefined)
  const client = new Client({ name: 'artex', version: '1.0.0' }, web ? { versionNegotiation: { mode: 'auto' } } : undefined)
  const said = () => redact(stdio?.said.trim() ?? '')
  try {
    await client.connect(transport, { timeout: 60_000 })
  } catch (err) {
    await client.close().catch(() => {})
    const why = err instanceof UnauthorizedError || /\b401\b/.test((err as Error).message) ? 'the server asks you to sign in (or for a key)' : `${(err as Error).message}${said() ? `: ${said()}` : ''}`
    throw new ProviderError(`Cannot connect to ${e.name}: ${why}`, 400)
  }
  return { client, busy: 0, said }
}

/** Run `fn` on the entry's connection (made on first use, closed after a while unused). Stop ends the call, and the
 *  server with it when nothing else is using it. */
async function use<T>(e: Entry, fn: (client: Client, signal: AbortSignal | undefined) => Promise<T>): Promise<T> {
  const signal = stopSignal()
  if (signal?.aborted) throw new StoppedError()
  let s = sessions.get(e.id)
  if (!s) {
    sessions.set(e.id, (s = open(e)))
    s.then(
      (x) => (x.client.onclose = () => sessions.get(e.id) === s && sessions.delete(e.id)),
      () => sessions.delete(e.id),
    )
  }
  const x = await s
  x.busy++
  clearTimeout(x.idle)
  try {
    return await fn(x.client, signal)
  } catch (err) {
    if (signal?.aborted) {
      if (x.busy === 1) closeMcp(e.id)
      throw new StoppedError()
    }
    if (err instanceof ProviderError) throw err
    throw new ProviderError(`${e.name}: ${(err as Error).message}${x.said() ? `: ${x.said()}` : ''}`, 400)
  } finally {
    x.busy--
    if (!x.busy) x.idle = setTimeout(() => closeMcp(e.id), IDLE_MS).unref()
  }
}

/** A tool's result in a shape result paths can read: content, structured, text and json (the text parsed). */
async function call(e: Entry, name: string, args: Record<string, unknown>) {
  const timeout = (settingsOf(e).timeout || 900) * 1000
  const r = await use(e, (client, signal) => client.callTool({ name, arguments: args }, { signal, timeout }))
  const content = (r.content ?? []) as { type: string; text?: string }[]
  const text = content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n')
  if (r.isError) throw new ProviderError(`${e.name}: ${text.slice(0, 500) || 'the tool failed'}`, 400)
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    /* not JSON */
  }
  return { content, structured: r.structuredContent as unknown, text, json }
}

const args = (template: unknown, inputs: Inputs) => (fillBody(template, inputs, RAW) ?? {}) as Record<string, unknown>

const driver = templated({
  send: (e, c, inputs) => call(e, (c as McpCall).tool, args((c as McpCall).args, inputs)),
  poll: (e, c, inputs) => call(e, (c as McpCall).poll!.tool, args((c as McpCall).poll!.args, inputs)),
  // The key stays with the server: a result elsewhere is fetched without it.
  download: (e, url) => download(url, configOf(e).transport === 'http' ? { origin: new URL(configOf(e).url!).origin, headers: {} } : null),
})

export async function listTools(e: Entry): Promise<McpTool[]> {
  return use(e, async (client, signal) => {
    const out: McpTool[] = []
    let cursor: string | undefined
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { signal, timeout: 60_000 })
      for (const t of page.tools) out.push({ name: t.name, description: (t.description ?? '').slice(0, 2000), schema: t.inputSchema })
      cursor = page.nextCursor
    } while (cursor && out.length < 500)
    return out
  })
}

/** A tool a chat agent uses: what it answered, as text. */
export async function chatCall(e: Entry, name: string, input: Record<string, unknown>) {
  const r = await call(e, name, input)
  const other = r.content.filter((c) => c.type !== 'text').map((c) => `[${c.type}]`).join(' ')
  return [r.text || (r.structured === undefined ? '' : JSON.stringify(r.structured)), other].filter(Boolean).join('\n') || '(no output)'
}

// -- suggestions ------------------------------------------------------------------

const LIKELY = {
  ask: /chat|complet|\bask\b|generate[_ -]?text|llm|prompt/i,
  image: /image|picture|draw|txt2img|text[_ -]?to[_ -]?image/i,
  model3d: /3d|mesh|glb|\bmodel\b.*(from|to)/i,
} as const

/** A starting mapping of one tool for a kind of job, from its input names: what the tool picker writes. */
function mapping(tool: McpTool, kind: keyof typeof LIKELY): McpCall {
  const props = (tool.schema as { properties?: Record<string, { type?: string }> } | undefined)?.properties ?? {}
  const map: Record<string, unknown> = {}
  for (const [name, spec] of Object.entries(props)) {
    const n = name.toLowerCase()
    if (/^(prompt|text|query|input|description|message)$/.test(n) || n.endsWith('prompt')) map[name] = '{prompt}'
    else if (/image|picture|reference/.test(n)) map[name] = spec?.type === 'array' ? [{ each: 'images', value: '{dataUrl}' }] : { $if: 'images', value: '{dataUrl}' }
    else if (['model', 'size', 'quality', 'width', 'height'].includes(n)) map[name] = `{${n}}`
    else if (/aspect/.test(n)) map[name] = '{aspect}'
    else if (/output.*(dir|folder|path)|(dir|folder)$/.test(n)) map[name] = '{outDir}'
  }
  const file = [{ path: 'json.url', as: 'url' as const }, { path: 'json.path', as: 'file' as const }, { path: 'text', as: 'file' as const }]
  return {
    tool: tool.name,
    args: map,
    output: kind === 'ask' ? [{ path: 'text' }] : kind === 'image' ? [{ path: 'content[type=image].data', as: 'base64' }, ...file] : file,
  }
}

/** For each kind of job, every tool mapped to it, and the one that looks fit ('' : none). */
export function suggest(tools: McpTool[]) {
  return Object.fromEntries(
    (Object.keys(LIKELY) as (keyof typeof LIKELY)[]).map((kind) => {
      const best = tools.find((t) => LIKELY[kind].test(t.name)) ?? tools.find((t) => LIKELY[kind].test(t.description))
      return [kind, { best: best?.name ?? '', calls: Object.fromEntries(tools.map((t) => [t.name, mapping(t, kind)])) }]
    }),
  )
}

/** Connects, lists the tools and checks the mapped ones are there; text and image calls are tried for real. */
async function test(e: Entry, spend = false) {
  const c = configOf(e)
  closeMcp(e.id)
  const tools = await listTools(e)
  const missing = (calls: McpCall[] = []) => calls.flatMap((x) => [x.tool, ...(x.poll ? [x.poll.tool] : [])]).filter((n) => !tools.some((t) => t.name === n))
  const gone = [...new Set([...missing(c.ask), ...missing(c.image), ...missing(c.model3d)])]
  if (gone.length) throw new ProviderError(`${e.name} has no tool named ${gone.join(', ')}`, 400)
  const sees = refsOf(e, 'ask') > 0
  const set = fromSettings(e, {
    calls: { text: !!c.ask, image: !!c.image, model3d: !!c.model3d },
    sees,
    refs: refsOf(e, 'image'),
    uses: (name) => uses(c.ask, name) || uses(c.image, name),
    available: [],
  })
  const connected = `Connected: ${tools.length} tool${tools.length === 1 ? '' : 's'}`
  if (!spend) return { detail: connected, available: [], caps: set.caps, kinds: set.kinds, tools }
  const { kinds, said } = await probe(e, set.caps, {
    sees,
    ...(c.ask ? { ask: (model, req) => driver.ask(e, model, req) } : {}),
    ...(c.image ? { image: (model, req) => driver.image(e, model, req) } : {}),
  })
  if (c.model3d && e.models.some((m) => m.kind === 'model3d')) {
    kinds.push('model3d')
    said.push('3D: the tool is there; no model was made')
  }
  return { detail: [connected, ...said].join('. '), available: [], caps: set.caps, kinds, tools }
}

export const mcp: AiDriver = { ...driver, test }
