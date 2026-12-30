/** Any command-line program, run once per call in an empty folder: how it is called and where its answer is are the
 *  connection's settings (CliConfig). Nothing here is about one vendor. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { DEFAULT_MODEL, type CliCall, type CliConfig, type Entry } from '@studio/core'
import { guideText, imageBytes, type AiDriver, type AskRequest, type ImageInput, type ImageReply, type ImageRequest } from '../driver.ts'
import { fill, fillArgs, fillJson, at, matches, pickPicture, pickText, pickValue, type Inputs } from '../mapping.ts'
import { ProviderError, StoppedError, stopSignal, type Usage } from '../run.ts'
import { childEnv, findProgram, runProgram, startProgram, stopProgram, type Ran } from '../spawn.ts'
import { hide } from '../secrets.ts'
import { fromSettings, probe } from '../probe.ts'

const configOf = (e: Entry) => e.config as unknown as CliConfig

function envOf(e: Entry, call?: CliCall, values: Record<string, string> = {}) {
  const c = configOf(e)
  // A declared key variable is the program's to use, and must not come back in a message.
  for (const name of c.passEnv ?? []) if (/key|token|secret|password/i.test(name)) hide(process.env[name] ?? '')
  const set = Object.fromEntries(Object.entries({ ...c.env, ...call?.env }).map(([k, v]) => [k, fill(v, values)]))
  return childEnv(c.passEnv, set)
}

/** The connection's extra folders, filled in (one naming an unset variable is left out). */
const folders = (e: Entry) =>
  (configOf(e).folders ?? []).flatMap((f) => {
    let missing = false
    const out = f.replace(/\{(home|env\.(\w+))\}/g, (_, what: string, name?: string) => {
      const v = what === 'home' ? os.homedir() : (process.env[name!] ?? '')
      if (!v) missing = true
      return v
    })
    return missing ? [] : [path.normalize(out)]
  })

function program(e: Entry) {
  try {
    return findProgram(configOf(e).command, folders(e))
  } catch (err) {
    throw new ProviderError(`${e.name}: ${(err as Error).message}`, 400)
  }
}

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'artex-cli-'))
const remove = (dir: string) => {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    console.warn('[ai] a temporary folder is still in use and was left behind')
  }
}

/** The end of what a failed run said (the useful part is usually last). */
const tail = (s: string) => s.trim().slice(-600)

/** A failed run as an error. Only a rate limit is worth sending again by itself: the rest could bill twice. */
function failure(e: Entry, said: string) {
  const limited = /rate.?limit|too many requests|\b429\b/i.test(said)
  return new ProviderError(`${e.name}: ${said || 'the program failed and said nothing'}`, limited ? 429 : 400)
}

interface CallInput {
  prompt: string
  images: ImageInput[]
  model: string
  mask?: ImageInput
  effort?: string
  quality?: string
  size?: string
  schema?: object
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/webp': 'webp' }

function aspectOf(size = '') {
  const [w, h] = size.split('x').map(Number)
  if (!w || !h) return ''
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
  return `${w / gcd(w, h)}:${h / gcd(w, h)}`
}

/** One run: the folder filled, the program run, and what it left handed to `read` before the folder goes. */
async function call<T>(e: Entry, spec: CliCall, input: CallInput, read: (r: Ran, values: Record<string, string>, started: number) => T): Promise<T> {
  if (stopSignal()?.aborted) throw new StoppedError()
  const found = program(e)
  const work = folder()
  try {
    const outDir = path.join(work, 'out')
    const inDir = path.join(work, 'in')
    fs.mkdirSync(outDir)
    fs.mkdirSync(inDir)
    for (const [name, text] of Object.entries(spec.files ?? {})) fs.writeFileSync(path.join(work, path.basename(name)), text)
    const write = (img: ImageInput, name: string) => {
      const b = imageBytes(img)
      const file = path.join(inDir, `${name}.${EXT[b.mime] ?? 'png'}`)
      fs.writeFileSync(file, b.data)
      return { image: file, mime: b.mime, base64: () => b.data.toString('base64') }
    }
    const images = input.images.slice(0, spec.refs ?? 0).map((img, i) => write(img, `image${i + 1}`))
    const schema = input.schema ? JSON.stringify(input.schema) : ''
    const schemaFile = schema ? path.join(inDir, 'schema.json') : ''
    if (schema) fs.writeFileSync(schemaFile, schema)
    const env: Record<string, string> = {}
    for (const m of JSON.stringify(spec.output).matchAll(/\{env\.([A-Za-z_]\w*)\}/g)) env[`env.${m[1]}`] = process.env[m[1]!] ?? ''
    const values: Record<string, string> = {
      prompt: input.prompt,
      model: input.model === DEFAULT_MODEL ? '' : input.model,
      effort: input.effort ?? '',
      quality: input.quality ?? '',
      size: input.size ?? '',
      aspect: aspectOf(input.size),
      schema,
      schemaFile,
      mask: input.mask ? write(input.mask, 'mask').image : '',
      images: images.map((i) => i.image).join('\n'),
      workDir: work,
      outDir,
      home: os.homedir(),
      ...env,
    }
    const inputs: Inputs = { values, images }
    const stdin = spec.stdin === undefined ? undefined : typeof spec.stdin === 'string' ? fill(spec.stdin, values) : `${JSON.stringify(fillJson(spec.stdin.json, inputs))}\n`
    const started = Date.now()
    const ran = await runProgram(found, fillArgs(spec.args, inputs), {
      cwd: work,
      env: envOf(e, spec, values),
      stdin,
      signal: stopSignal(),
      timeoutMs: (configOf(e).timeout || 900) * 1000,
    })
    if (ran.killed === 'stop') throw new StoppedError()
    if (ran.killed === 'timeout') throw new ProviderError(`${e.name} did not finish in time and was stopped`, 400)
    if (ran.killed === 'output') throw new ProviderError(`${e.name} printed more than Artex reads and was stopped`, 400)
    const said = pickText(spec.error, ran.stdout)
    if (said || ran.code !== 0) throw failure(e, said.slice(0, 600) || tail(ran.stderr) || tail(ran.stdout))
    if (spec.session) values.session = pickText([spec.session], ran.stdout).replace(/[^\w.-]/g, '').replace(/^\.+/, '')
    return read(ran, values, started)
  } finally {
    remove(work)
  }
}

function usageOf(spec: CliCall, stdout: string): Usage | undefined {
  const u = spec.usage && (pickValue(spec.usage, stdout) as Record<string, unknown> | undefined)
  if (!u || typeof u !== 'object') return undefined
  const n = (k: string) => (typeof u[k] === 'number' ? (u[k] as number) : undefined)
  return { input_tokens: n('input_tokens'), output_tokens: n('output_tokens'), total_tokens: n('total_tokens') }
}

function need(e: Entry, kind: 'ask' | 'image') {
  const spec = configOf(e)[kind]
  if (!spec) throw new ProviderError(`${e.name} has no ${kind === 'ask' ? 'text' : 'image'} call set up`, 400)
  return spec
}

async function ask(e: Entry, model: string, req: AskRequest) {
  const spec = need(e, 'ask')
  return call(e, spec, { prompt: req.prompt, images: req.images, model, effort: req.effort, schema: req.schema }, (ran) => {
    const text = pickText(spec.output, ran.stdout)
    if (!text) throw failure(e, `no answer found in what it printed: ${tail(ran.stdout) || tail(ran.stderr) || '(nothing)'}`)
    return { text, usage: usageOf(spec, ran.stdout) }
  })
}

async function image(e: Entry, model: string, req: ImageRequest): Promise<ImageReply> {
  const spec = need(e, 'image')
  const prompt = [
    req.guide ? guideText(req.guide) : '',
    req.prompt,
    req.size ? `Picture size: ${req.size} pixels (aspect ${aspectOf(req.size)}).` : '',
    req.transparent ? 'The background is transparent (a real alpha channel).' : req.opaque ? 'The background is opaque.' : '',
  ].filter(Boolean).join('\n\n')
  const got = await call(e, spec, { prompt, images: req.images, model, mask: req.mask, quality: req.quality, size: req.size }, (ran, values, started) => {
    const data = pickPicture(spec.output, ran.stdout, values, started)
    if (!data) throw failure(e, `no picture came back. It said: ${tail(ran.stdout) || tail(ran.stderr) || '(nothing)'}`)
    return { data, usage: usageOf(spec, ran.stdout) }
  })
  try {
    return { png: await sharp(got.data).png().toBuffer(), usage: got.usage }
  } catch {
    throw new ProviderError(`${e.name}: the result is not a picture`, 400)
  }
}

const uses = (spec: CliCall | undefined, name: string) => !!spec && JSON.stringify([spec.args, spec.stdin ?? '', spec.env ?? {}]).includes(name)

/** A free command of the connection's own (sign-in check, model list). */
async function query(e: Entry, args: string[], timeoutMs = 60_000): Promise<Ran> {
  const found = program(e)
  const work = folder()
  try {
    return await runProgram(found, args, { cwd: work, env: envOf(e), timeoutMs, signal: stopSignal() })
  } finally {
    remove(work)
  }
}

async function listModels(e: Entry): Promise<string[]> {
  const m = configOf(e).models
  if (!m) return []
  const ran = await query(e, m.args)
  if (ran.code !== 0) return []
  let found: string[] = []
  if (m.path !== undefined) {
    try {
      const list = at(JSON.parse(ran.stdout), m.path)
      if (Array.isArray(list)) found = list.filter((x) => matches(x, m.where)).map((x) => String(m.id ? at(x, m.id) : x))
    } catch {
      return []
    }
  } else {
    const pattern = new RegExp(m.pattern || '^(\\S+)')
    found = ran.stdout.split(/\r?\n/).map((l) => pattern.exec(l.trim())?.[1] ?? '').filter(Boolean)
  }
  return [...new Set(found)].slice(0, 500)
}

export const stripAnsi = (s: string) => s.replace(/\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)?|[@-_])/g, '')

export function installed(e: Entry) {
  try {
    program(e)
    return true
  } catch {
    return false
  }
}

/** Whether the CLI says it is signed in, and as whom. Throws when that could not be told: a sign-in command may drop
 *  the sign-in there is, so "don't know" must never read as "signed out". */
export async function signedIn(e: Entry): Promise<{ ok: boolean; account?: string }> {
  const s = configOf(e).signIn
  if (!s) return { ok: true }
  const ran = await query(e, s.args)
  if (ran.killed === 'stop') throw new StoppedError()
  const said = stripAnsi(`${ran.stdout}\n${ran.stderr}`)
  const unknown = () => new ProviderError(`${e.name}: could not tell whether it is signed in`, 400)
  if (ran.killed) throw unknown()
  if (s.no && new RegExp(s.no, 'i').test(said)) return { ok: false }
  if (ran.code === 0 && (!s.ok || new RegExp(s.ok, 'i').test(said))) {
    const account = s.account ? new RegExp(s.account, 'i').exec(said)?.[1]?.trim().slice(0, 100) : undefined
    return { ok: true, ...(account ? { account } : {}) }
  }
  if (s.no || ran.code === null) throw unknown()
  return { ok: false }
}

/** A sign-in command, running with its input open. `cleanup` once it has ended. */
export function startLogin(e: Entry, way: number) {
  const login = configOf(e).login![way]!
  const found = program(e)
  const work = folder()
  try {
    const child = startProgram(found, login.args, { cwd: work, env: envOf(e, { env: login.env } as unknown as CliCall) })
    // A browser it opened is left alone when a program is stopped by itself.
    const own = process.platform === 'win32' && /\.exe$/i.test(found.file) && !found.prefix.length
    return { child, stop: () => stopProgram(child, !own), cleanup: () => remove(work) }
  } catch (err) {
    remove(work)
    throw new ProviderError(`${e.name}: ${(err as Error).message}`, 400)
  }
}

export async function logout(e: Entry) {
  const args = configOf(e).logout?.args
  if (!args) throw new ProviderError(`${e.name} has no sign-out command: sign out in a terminal`, 400)
  const ran = await query(e, args)
  if (ran.code !== 0) throw new ProviderError(`${e.name} could not sign out: ${tail(stripAnsi(ran.stderr || ran.stdout))}`, 400)
}

/** Installed, signed in, and the model list. With `spend`, also one small real call per kind of model. */
async function test(e: Entry, spend = false) {
  const c = configOf(e)
  program(e)
  // What the check prints is not repeated: it may name the account.
  if (!(await signedIn(e)).ok) throw new ProviderError(`${e.name} is not signed in: ${c.login ? 'press its sign-in button' : 'sign in with it in a terminal'}, then test again`, 400)
  const available = await listModels(e)
  const sees = (c.ask?.refs ?? 0) > 0
  const set = fromSettings(e, {
    calls: { text: !!c.ask, image: !!c.image, model3d: false },
    sees,
    refs: c.image?.refs ?? 0,
    uses: (name) => uses(c.ask, name) || uses(c.image, name),
    available,
  })
  if (!set.kinds.length) throw new ProviderError('Name a model and set up its call, then test again', 400)
  if (!spend) return { detail: ['Connected', ...set.said].join('. '), available, caps: set.caps, kinds: set.kinds }
  const { kinds, said } = await probe(e, set.caps, {
    sees,
    ask: (model, req) => ask(e, model, req),
    image: (model, req) => image(e, model, req),
  })
  if (!kinds.length) throw new ProviderError(said.join('. '), 400)
  return { detail: said.join('. '), available, caps: set.caps, kinds }
}

export const cli: AiDriver = { ask, image, test }
