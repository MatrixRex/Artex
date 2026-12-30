/** OpenAI-compatible APIs: the Responses API (with its image_generation tool) and the Images API.
 *
 *  Servers differ, so what one refused is remembered (per server and model) and not asked for again.
 */
import { Agent, fetch, FormData } from 'undici'
import { parseModelRef, type Caps, type Entry } from '@studio/core'
import { imageBytes, dataUrl, guideText, type AiDriver, type AskRequest, type ImageInput, type ImageReply, type ImageRequest } from '../driver.ts'
import { notListed, probe } from '../probe.ts'
import { entryKey, roleRef } from '../registry.ts'
import { ProviderError, StoppedError, stopSignal, type Usage } from '../run.ts'

// Image generation at high quality can take several minutes before the first byte.
const agent = new Agent({ headersTimeout: 15 * 60_000, bodyTimeout: 15 * 60_000, connections: 64 })

const CAPS: Caps = { json: true, effort: true, maxRefs: 16, mask: true, transparent: true, size: 'exact', quality: true, vision: true }

const baseOf = (e: Entry) => String(e.config.baseUrl)

/** A call to the connection's server. The key goes nowhere else: redirects are followed only below the base URL. */
async function request(e: Entry, url: string, init: { body?: string | FormData; json?: boolean; timeoutMs?: number } = {}) {
  const stop = stopSignal()
  if (stop?.aborted) throw new StoppedError()
  const timeout = AbortSignal.timeout(init.timeoutMs ?? 15 * 60_000)
  const method = init.body ? 'POST' : 'GET'
  const key = entryKey(e)
  const base = baseOf(e)
  let target = `${base}${url}`
  let res
  for (let hop = 0; ; hop++) {
    try {
      res = await fetch(target, {
        method,
        headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(init.json ? { 'Content-Type': 'application/json' } : {}) },
        body: init.body,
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
    const next = location ? new URL(location, target) : null
    const keepsBody = method === 'GET' || res.status === 307 || res.status === 308
    if (!next || hop >= 3 || !keepsBody || !next.href.startsWith(`${base}/`))
      throw new ProviderError(`${e.name} redirected the call away from its server address${next ? ` (to ${next.host})` : ''}; nothing was sent there`, 400)
    target = next.href
  }
  const text = await res.text().catch((err) => {
    if (stop?.aborted) throw new StoppedError()
    throw new ProviderError(`Lost the response from ${e.name}: ${(err as Error).message}`)
  })
  if (!res.ok) {
    const retryAfter = Number(res.headers.get('retry-after')) || 0
    throw new ProviderError(`HTTP ${res.status}: ${text.slice(0, 500)}`, res.status, retryAfter)
  }
  try {
    return JSON.parse(text) as Record<string, any>
  } catch {
    throw new ProviderError(`Bad response from ${e.name}: ${text.slice(0, 300)}`, res.status)
  }
}

const postJson = (e: Entry, url: string, body: unknown) => request(e, url, { body: JSON.stringify(body), json: true })

function content(text: string, images: ImageInput[]) {
  return [{ type: 'input_text', text }, ...images.map((i) => ({ type: 'input_image', image_url: dataUrl(i) }))]
}

function outputText(resp: Record<string, any>): string {
  if (resp.output_text) return resp.output_text
  const parts: string[] = []
  for (const item of resp.output ?? []) for (const c of item.content ?? []) if (c.type === 'output_text' || c.type === 'text') parts.push(c.text ?? '')
  return parts.join('')
}

/** "<server> <model>" the server refused a reasoning effort for. */
const noEffort = new Set<string>()
/** ... refused input_fidelity for. */
const noFidelity = new Set<string>()
/** ... does not have (a 2.6 image model): its 2.5 one is used. */
const unavailable = new Set<string>()
/** Servers that refused a forced image_generation tool. */
const noForcedImage = new Set<string>()

async function ask(e: Entry, model: string, req: AskRequest) {
  const body: Record<string, unknown> = { model, input: [{ role: 'user', content: content(req.prompt, req.images) }] }
  const id = `${baseOf(e)} ${model}`
  let resp
  if (req.effort && !noEffort.has(id)) {
    try {
      resp = await postJson(e, '/responses', { ...body, reasoning: { effort: req.effort } })
    } catch (err) {
      if (!(err instanceof ProviderError) || err.status !== 400 || !/reasoning|effort/i.test(err.message)) throw err
      noEffort.add(id)
    }
  }
  resp ??= await postJson(e, '/responses', body)
  return { text: outputText(resp), usage: resp.usage as Usage | undefined }
}

/** Map a GPT-Image 2.6 model to its 2.5 counterpart when 2.6 is unavailable. */
const olderModel = (model: string) => (model.startsWith('gpt-image-2.6') ? model.replace('gpt-image-2.6', 'gpt-image-2.5') : model)

function isModelUnavailable(err: unknown): boolean {
  if (!(err instanceof ProviderError)) return false
  if (err.status === 404) return true
  if (err.status !== 400 && err.status !== 503) return false
  return /model|not supported|not found|does not exist|unavailable|auth_unavailable|unknown|invalid/i.test(err.message)
}

async function image(e: Entry, model: string, req: ImageRequest): Promise<ImageReply> {
  const id = `${baseOf(e)} ${model}`
  // Masked edits ask the model to stay close to the input, so its copy of the part that stays lines up with the
  // original; a server that does not take the option gets the plain call.
  if (req.mask && !noFidelity.has(id)) {
    try {
      return await withOlder(e, model, { ...req, inputFidelity: 'high' })
    } catch (err) {
      if (err instanceof StoppedError || !/fidelity/i.test((err as Error).message)) throw err
      noFidelity.add(id)
      console.log('[ai] input_fidelity not supported here: plain edits from now on')
    }
  }
  return withOlder(e, model, req)
}

type DrawRequest = ImageRequest & { inputFidelity?: 'high' }

async function withOlder(e: Entry, model: string, req: DrawRequest): Promise<ImageReply> {
  const older = olderModel(model)
  const id = `${baseOf(e)} ${model}`
  if (unavailable.has(id)) return draw(e, older, req)
  try {
    return await draw(e, model, req)
  } catch (err) {
    if (older === model || !isModelUnavailable(err)) throw err
    unavailable.add(id)
    return draw(e, older, req)
  }
}

/** The text model that drives the image tool: the text role's when it is on this connection, else its first one. */
function chatModel(e: Entry) {
  const assigned = parseModelRef(roleRef('text'))
  return assigned?.entry === e.id ? assigned.model : e.models.find((m) => m.kind === 'text')?.id
}

async function draw(e: Entry, model: string, req: DrawRequest): Promise<ImageReply> {
  const chat = chatModel(e)
  if (!chat) return imagesApi(e, model, req)
  const tool: Record<string, unknown> = {
    type: 'image_generation',
    model,
    size: req.size ?? '1024x1024',
    quality: req.quality ?? 'high',
    output_format: 'png',
  }
  if (req.transparent) tool.background = 'transparent'
  else if (req.opaque) tool.background = 'opaque'
  if (req.mask) tool.input_image_mask = { image_url: dataUrl(req.mask) }
  if (req.inputFidelity) tool.input_fidelity = req.inputFidelity
  const parts = content(req.prompt, req.images)
  const body = (force: boolean) => ({
    model: chat,
    input: [
      {
        role: 'user',
        content: [
          // Not forced, the model decides whether to draw: tell it to.
          ...(force ? [] : [{ type: 'input_text', text: 'Draw the picture described below with the image_generation tool. Do not answer in text.' }]),
          ...(req.guide ? [{ type: 'input_text', text: guideText(req.guide) }] : []),
          ...parts,
        ],
      },
    ],
    tools: [tool],
    ...(force ? { tool_choice: { type: 'image_generation' } } : {}),
  })
  const picture = (resp: Record<string, any>): ImageReply | null => {
    for (const item of resp.output ?? []) {
      if (item.type === 'image_generation_call' && item.result)
        return { png: Buffer.from(item.result, 'base64'), revisedPrompt: item.revised_prompt as string | undefined, usage: resp.usage as Usage | undefined }
    }
    return null
  }
  const server = baseOf(e)
  try {
    if (!noForcedImage.has(server)) {
      try {
        const out = picture(await postJson(e, '/responses', body(true)))
        if (out) return out
      } catch (err) {
        if (!(err instanceof ProviderError) || err.status !== 400 || !/cannot be forced/i.test(err.message)) throw err
        noForcedImage.add(server)
      }
    }
  } catch (err) {
    // No Responses API on this server: draw through the Images API.
    if (err instanceof ProviderError && (err.status === 404 || err.status === 405)) return imagesApi(e, model, req)
    throw err
  }
  // Some servers refuse a forced image tool: ask without forcing, and if the model still answers in text, draw through
  // the Images API.
  const resp = await postJson(e, '/responses', body(false))
  const out = picture(resp)
  if (out) return out
  const said = outputText(resp).slice(0, 300)
  try {
    return await imagesApi(e, model, req)
  } catch (err) {
    if (err instanceof StoppedError) throw err
    const p = err instanceof ProviderError ? err : null
    throw new ProviderError(`No image returned. Model said: ${said || '(nothing)'}; Images API: ${(err as Error).message}`, p?.status ?? 0, p?.retryAfter ?? 0)
  }
}

/** /images/generations (no pictures) or /images/edits (pictures and mask). The guide goes in the prompt, as there is
 *  no chat model to write one. */
async function imagesApi(e: Entry, model: string, req: ImageRequest): Promise<ImageReply> {
  const prompt = req.guide ? `${guideText(req.guide)}\n\n${req.prompt}` : req.prompt
  const background = req.transparent ? 'transparent' : req.opaque ? 'opaque' : undefined
  let resp
  if (!req.images.length) {
    resp = await postJson(e, '/images/generations', {
      model,
      prompt,
      size: req.size ?? '1024x1024',
      quality: req.quality ?? 'high',
      output_format: 'png',
      ...(background ? { background } : {}),
    })
  } else {
    const form = new FormData()
    form.append('model', model)
    form.append('prompt', prompt)
    req.images.forEach((img, i) => {
      const b = imageBytes(img)
      form.append('image[]', new Blob([new Uint8Array(b.data)], { type: b.mime }), `image${i}.${b.mime.split('/')[1] || 'png'}`)
    })
    if (req.mask) form.append('mask', new Blob([new Uint8Array(imageBytes(req.mask).data)], { type: 'image/png' }), 'mask.png')
    form.append('size', req.size ?? '1024x1024')
    form.append('quality', req.quality ?? 'high')
    form.append('output_format', 'png')
    if (background) form.append('background', background)
    resp = await request(e, '/images/edits', { body: form })
  }
  const b64 = ((resp.data ?? []) as { b64_json?: string }[]).find((d) => d.b64_json)?.b64_json
  if (!b64) throw new ProviderError('No image in the response', 502)
  return { png: Buffer.from(b64, 'base64'), usage: resp.usage as Usage | undefined }
}

/** The model list, which is free. */
async function listed(e: Entry) {
  let available: string[]
  try {
    const data = await request(e, '/models', { timeoutMs: 30_000 })
    available = ((data.data ?? []) as { id?: string }[]).map((m) => m.id ?? '').filter(Boolean).sort()
  } catch (err) {
    const status = err instanceof ProviderError ? err.status : 0
    if ((status === 404 || status === 405) && e.models.length) return { detail: 'Connected. The server has no model list: the names are used as written.', available: [] as string[], caps: CAPS }
    if (status === 401 || status === 403) throw new ProviderError(`The server did not accept the key (${(err as Error).message})`, status)
    throw err
  }
  for (const m of available) unavailable.delete(`${baseOf(e)} ${m}`)
  const missing = e.models.filter((m) => !available.includes(m.id)).map((m) => m.id)
  return { detail: missing.length ? `Connected. Not in the server's list: ${missing.join(', ')}` : 'Connected', available, caps: CAPS }
}

/** With `spend`, also one small real call per kind of model. */
async function test(e: Entry, spend = false) {
  const free = await listed(e)
  if (!spend) return free
  const caps = { ...CAPS }
  const { kinds, said } = await probe(e, caps, { sees: true, ask: (model, req) => ask(e, model, req), image: (model, req) => image(e, model, req) })
  if (!kinds.length) throw new ProviderError(said.join('. ') || 'Name a model, then test again', 400)
  return { detail: [...said, ...notListed(e, free.available)].join('. '), available: free.available, caps, kinds }
}

export const openai: AiDriver = { ask, image, test }
