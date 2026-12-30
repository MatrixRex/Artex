/** What `http` and `mcp` connections share: a call is a JSON template filled with the inputs, a job it starts is
 *  polled until it ends, and the result is picked out of the answer. How the call travels is the driver's (Wire). */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { DEFAULT_MODEL, type Entry, type HttpCall, type McpCall, type ResultPick } from '@studio/core'
import { guideText, imageBytes, type AskRequest, type ImageInput, type ImageReply, type ImageRequest, type Model3dReply, type Model3dRequest } from './driver.ts'
import { all, at, inside, type Inputs, type PictureInput } from './mapping.ts'
import { ProviderError, remoteSlot, StoppedError, stopSignal, type Usage } from './run.ts'

export type Call = HttpCall | McpCall
export type CallKind = 'ask' | 'image' | 'model3d'

/** Placeholders that stand for a JSON value, not text. */
export const RAW = new Set(['schema', 'polycount', 'width', 'height'])

export interface Wire {
  send(e: Entry, call: Call, inputs: Inputs): Promise<unknown>
  poll(e: Entry, call: Call, inputs: Inputs): Promise<unknown>
  download(e: Entry, url: string): Promise<Buffer>
}

interface Settings {
  ask?: Call[]
  image?: Call[]
  model3d?: Call[]
  refs?: number
  aspects?: string[]
  folder?: string
  timeout?: number
}

export const settingsOf = (e: Entry) => e.config as unknown as Settings

export const uses = (calls: Call[] | undefined, name: string) => !!calls && JSON.stringify(calls).includes(name)

/** Pictures a call of this kind takes. */
export function refsOf(e: Entry, kind: CallKind) {
  const c = settingsOf(e)
  const takes = ['{base64}', '{dataUrl}', '{image}'].some((n) => uses(c[kind], n))
  return takes ? (c.refs ?? 8) : 0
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
  polycount?: number
  onProgress?: (percent: number) => void
}

function aspectOf(size = '', allowed?: string[]) {
  const [w, h] = size.split('x').map(Number)
  if (!w || !h) return ''
  const ratio = (s: string) => {
    const [a, b] = s.split(':').map(Number)
    return Math.log(a! / b!)
  }
  if (allowed?.length) return [...allowed].sort((a, b) => Math.abs(ratio(a) - Math.log(w / h)) - Math.abs(ratio(b) - Math.log(w / h)))[0]!
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
  return `${w / gcd(w, h)}:${h / gcd(w, h)}`
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/webp': 'webp' }

const sleep = (ms: number) =>
  new Promise<void>((resolve, reject) => {
    const stop = stopSignal()
    if (stop?.aborted) return reject(new StoppedError())
    const done = () => {
      clearTimeout(timer)
      reject(new StoppedError())
    }
    const timer = setTimeout(() => {
      stop?.removeEventListener('abort', done)
      resolve()
    }, ms)
    stop?.addEventListener('abort', done, { once: true })
  })

/** The value a job or status path names; "*" takes the first, as result picks allow it too. */
const first = (v: unknown, p: string) => all(v, p)[0]

/** Send, and for a job that answers later: remember it, then ask until it ends. A remembered job is not sent again. */
async function answer(wire: Wire, e: Entry, call: Call, inputs: Inputs, slotName: string, input: CallInput): Promise<unknown> {
  if (!call.poll) return wire.send(e, call, inputs)
  const slot = remoteSlot(slotName)
  let job = slot?.get()
  if (job === '') {
    slot!.clear()
    throw new ProviderError(`${e.name}: Artex closed while this was being sent, so it may have been accepted. Check there before running it again.`, 400)
  }
  if (job === undefined) {
    slot?.set('')
    let started: unknown
    try {
      started = await wire.send(e, call, inputs)
    } catch (err) {
      slot?.clear()
      if (err instanceof StoppedError || (err instanceof ProviderError && (err.status === 429 || !err.retryable))) throw err
      // Lost on the way or a server error: it may have been accepted, so it is not sent again by itself.
      throw new ProviderError(`${(err as Error).message}. It may have been accepted: check there before running it again.`, 400)
    }
    job = (call.job ?? ['id']).map((p) => first(started, p)).find((v): v is string | number => (typeof v === 'string' && !!v) || typeof v === 'number')?.toString()
    if (!job) {
      slot?.clear()
      throw new ProviderError(`${e.name} started no job: ${JSON.stringify(started).slice(0, 300)}`, 400)
    }
    slot?.set(job)
  }
  const spec = call.poll
  const end = Date.now() + (settingsOf(e).timeout || 3600) * 1000
  const values = { ...inputs.values, job }
  let lost = 0
  let last = -1
  for (;;) {
    let got: unknown
    try {
      got = await wire.poll(e, call, { values, images: inputs.images })
      lost = 0
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err
      if (err.status === 404) slot?.clear()
      if (!err.retryable || ++lost > 5) throw err
      await sleep(Math.min(30, err.retryAfter || 2 * lost) * 1000)
      continue
    }
    const status = String(first(got, spec.status) ?? '')
    const progress = Math.round(Number(spec.progress ? first(got, spec.progress) : NaN))
    if (Number.isFinite(progress) && progress !== last) input.onProgress?.((last = Math.max(0, Math.min(100, progress))))
    if (spec.done.includes(status)) return got
    if (spec.failed.includes(status)) {
      slot?.clear()
      throw new ProviderError(`${e.name}: ${String((spec.error && first(got, spec.error)) || `the job ended as ${status}`).slice(0, 400)}`, 400)
    }
    if (Date.now() > end) throw new ProviderError(`${e.name} did not finish in time`, 400)
    await sleep(spec.intervalMs ?? 3000)
  }
}

export interface Found {
  text?: string
  data?: Buffer
}

/** The first pick that gives a result. */
async function collect(wire: Wire, e: Entry, picks: ResultPick[], response: unknown, folders: string[]): Promise<Found | null> {
  for (const p of picks) {
    const found = all(response, p.path).filter((v) => v !== '')
    if (!found.length) continue
    const as = p.as ?? 'text'
    if (as === 'text') {
      const texts = found.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))
      return { text: p.join ? texts.join('') : texts.at(-1) }
    }
    const v = found.at(-1)
    if (typeof v !== 'string') continue
    if (as === 'base64') return { data: Buffer.from(v.replace(/^data:[^,]*,/, ''), 'base64') }
    if (as === 'url') return { data: await wire.download(e, v) }
    const file = folders.map((dir) => inside(dir, v)).find((f) => !!f)
    if (!file) throw new ProviderError(`${e.name}: the result file is not inside the folder it may write to`, 400)
    return { data: fs.readFileSync(file) }
  }
  return null
}

/** One call of a kind: the variant for this many pictures, filled, run and picked. */
export async function runCall(wire: Wire, e: Entry, kind: CallKind, input: CallInput): Promise<Found & { usage?: Usage; job?: string; response: unknown }> {
  if (stopSignal()?.aborted) throw new StoppedError()
  const c = settingsOf(e)
  const pictures = input.images.slice(0, refsOf(e, kind))
  const call = c[kind]?.find((x) => pictures.length >= (x.minImages ?? 0) && pictures.length <= (x.maxImages ?? Infinity))
  if (!call) throw new ProviderError(`${e.name} has no ${kind === 'ask' ? 'text' : kind === 'image' ? 'image' : '3D'} call for ${pictures.length} pictures`, 400)
  const template = JSON.stringify(call)
  // A folder only for a call that hands files over: it is in use until the job ends.
  const needed = template.includes('{image}') || template.includes('{outDir}') || call.output.some((p) => p.as === 'file')
  const outDir = needed ? fs.mkdtempSync(path.join(os.tmpdir(), 'artex-cli-')) : ''
  try {
    const images: PictureInput[] = pictures.map((img, i) => {
      const b = imageBytes(img)
      const file = path.join(outDir, `in${i + 1}.${EXT[b.mime] ?? 'png'}`)
      if (template.includes('{image}')) fs.writeFileSync(file, b.data)
      return { image: file, mime: b.mime, base64: () => b.data.toString('base64') }
    })
    const [w, h] = (input.size ?? '').split('x')
    const first = images[0]
    const base64 = first && /\{(base64|dataUrl)\}/.test(template) ? first.base64() : ''
    const mask = input.mask ? imageBytes(input.mask) : null
    const values: Record<string, string> = {
      prompt: input.prompt,
      model: input.model === DEFAULT_MODEL ? '' : input.model,
      effort: input.effort ?? '',
      quality: input.quality ?? '',
      size: input.size ?? '',
      width: w && h ? w : '',
      height: w && h ? h : '',
      aspect: aspectOf(input.size, c.aspects),
      schema: input.schema ? JSON.stringify(input.schema) : '',
      polycount: input.polycount ? String(input.polycount) : '',
      mask: mask ? `data:${mask.mime};base64,${mask.data.toString('base64')}` : '',
      image: first?.image ?? '',
      mime: first?.mime ?? '',
      base64,
      dataUrl: base64 ? `data:${first!.mime};base64,${base64}` : '',
      outDir,
      job: '',
    }
    const response = await answer(wire, e, call, { values, images }, `${e.id}:${input.model}:${kind}`, input)
    const found = await collect(wire, e, call.output, response, [outDir, c.folder ?? ''].filter(Boolean))
    const u = (call as HttpCall).usage ? (at(response, (call as HttpCall).usage!) as Record<string, unknown> | undefined) : undefined
    const n = (...keys: string[]) => keys.map((k) => u?.[k]).find((v): v is number => typeof v === 'number')
    const usage = u ? { input_tokens: n('input_tokens', 'total_input_tokens'), output_tokens: n('output_tokens', 'total_output_tokens'), total_tokens: n('total_tokens') } : undefined
    return { ...found, usage, response }
  } finally {
    if (outDir) fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

const nothing = (e: Entry, what: string, response: unknown) =>
  new ProviderError(`${e.name}: no ${what} found in the answer: ${JSON.stringify(response).slice(0, 300)}`, 400)

export function templated(wire: Wire) {
  async function ask(e: Entry, model: string, req: AskRequest) {
    const r = await runCall(wire, e, 'ask', { ...req, model })
    const text = r.text ?? r.data?.toString('utf8')
    if (!text) throw nothing(e, 'text', r.response)
    return { text, usage: r.usage }
  }

  async function image(e: Entry, model: string, req: ImageRequest): Promise<ImageReply> {
    const prompt = [
      req.guide ? guideText(req.guide) : '',
      req.prompt,
      req.size ? `Picture size: ${req.size} pixels (aspect ${aspectOf(req.size)}).` : '',
      req.transparent ? 'The background is transparent (a real alpha channel).' : req.opaque ? 'The background is opaque.' : '',
    ].filter(Boolean).join('\n\n')
    const r = await runCall(wire, e, 'image', { prompt, images: req.images, model, mask: req.mask, quality: req.quality, size: req.size })
    if (!r.data) throw nothing(e, 'picture', r.response)
    try {
      return { png: await sharp(r.data).png().toBuffer(), usage: r.usage }
    } catch {
      throw new ProviderError(`${e.name}: the result is not a picture`, 400)
    }
  }

  async function model3d(e: Entry, model: string, req: Model3dRequest): Promise<Model3dReply> {
    const r = await runCall(wire, e, 'model3d', { ...req, model })
    if (!r.data) throw nothing(e, '3D model', r.response)
    if (r.data.subarray(0, 4).toString('latin1') !== 'glTF') throw new ProviderError(`${e.name}: the result is not a .glb model`, 400)
    return { glb: r.data }
  }

  return { ask, image, model3d }
}
