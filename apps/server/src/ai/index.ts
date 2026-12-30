/** The studio's one way to AI: askJson, askText and generateImage go to whatever connection holds the role. */
import { parseModelRef, type AiState, type Driver, type Entry, type ModelKind, type ModelRef, type Role, type TestCost, type TestResult } from '@studio/core'
import type { AiDriver, Effort, ImageInput, ImageReply, ImageRequest, Model3dReply, Model3dRequest } from './driver.ts'
import { cli } from './drivers/cli.ts'
import { http } from './drivers/http.ts'
import { mcp } from './drivers/mcp.ts'
import { openai } from './drivers/openai.ts'
import { withFallbacks } from './fallbacks.ts'
import { AI_PRESETS } from './presets.ts'
import { entryKeyState, getEntry, listEntries, permissionsOf, roleRef, roleStatus, saveTest, testOf } from './registry.ts'
import { countUsage, noteFailure, ProviderError, StoppedError, stopRequested, type Usage } from './run.ts'
import { keychainAvailable, redact } from './secrets.ts'
import { getSettings } from '../library.ts'

export { ProviderError, StoppedError, stopRequested, withSignal, type Usage } from './run.ts'
export { roleRef, roleStatus } from './registry.ts'
export type { Effort, ImageInput } from './driver.ts'

const drivers: Partial<Record<Driver, AiDriver>> = { openai, cli, http, mcp }

function driverOf(e: Entry) {
  const d = drivers[e.driver]
  if (!d) throw new ProviderError(`${e.name}: that kind of connection is not available yet`, 400)
  return d
}

const WHAT: Record<Role, string> = { text: 'text', vision: 'vision', image: 'image', imageEdit: 'image editing', model3d: '3D model' }

function target(role: Role, override?: string) {
  const ref = roleRef(role, override)
  const at = parseModelRef(ref)
  const entry = at && getEntry(at.entry)
  if (!at || !entry) {
    const why = roleStatus()[role].reason
    throw new ProviderError(`No ${WHAT[role]} model is set up${why && why !== 'No model is assigned' ? ` (${why})` : ''}. Open AI providers in Settings.`, 400)
  }
  return { ref, entry, model: at.model, driver: driverOf(entry) }
}

/** Calls running per connection, and until when a rate limit keeps new ones waiting. */
const gates = new Map<string, { running: number; until: number }>()

/** `what`: what the call was for, so an error can be helped with; none for the help call itself. */
async function limited<T>(e: Entry, what: string, fn: () => Promise<T>): Promise<T> {
  let g = gates.get(e.id)
  if (!g) gates.set(e.id, (g = { running: 0, until: 0 }))
  while (g.running >= e.concurrency || Date.now() < g.until) {
    if (stopRequested()) throw new StoppedError()
    await new Promise((r) => setTimeout(r, 50))
  }
  g.running++
  try {
    return await fn()
  } catch (err) {
    if (err instanceof ProviderError && err.rateLimited) g.until = Date.now() + Math.min(120, err.retryAfter || 2) * 1000
    else if (what && !(err instanceof StoppedError)) noteFailure({ entry: e.id, what, message: redact((err as Error).message) })
    throw err
  } finally {
    g.running--
  }
}

type Images = (ImageInput | '' | null | undefined)[]
const given = (images: Images) => images.filter((i): i is ImageInput => !!i)

export interface AskOptions {
  effort?: Effort
  model?: ModelRef
  schema?: object
  /** A call whose own errors are not offered help with. */
  quiet?: boolean
}

/** Plain text, with optional reference images (they need the vision model). */
export async function askText(prompt: string, images: Images = [], o: AskOptions = {}) {
  const pictures = given(images)
  const role: Role = pictures.length ? 'vision' : 'text'
  const t = target(role, o.model)
  const r = await limited(t.entry, o.quiet ? '' : WHAT[role], () => t.driver.ask(t.entry, t.model, { prompt, images: pictures, effort: o.effort, schema: o.schema }))
  countUsage(r.usage, 0)
  return r
}

/** A JSON object. */
export async function askJson<T = Record<string, any>>(prompt: string, images: Images = [], o: AskOptions = {}): Promise<{ data: T; usage?: Usage }> {
  const { text, usage } = await askText(prompt, images, o)
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) throw new ProviderError(`Model did not return JSON: ${text.slice(0, 300)}`)
  try {
    return { data: JSON.parse(m[0]) as T, usage }
  } catch (e) {
    throw new ProviderError(`Bad JSON from model (${(e as Error).message}): ${text.slice(0, 300)}`)
  }
}

export interface GenerateOptions extends Omit<ImageRequest, 'images'> {
  images?: Images
  model?: ModelRef
}

/** `http` and `mcp` connections hand the prompt straight to an image model, which draws whatever it reads: given a
 *  whole art guide it draws a guide sheet. So the text model writes one picture prompt from both; without one, the
 *  request goes first and the guide is marked as style only. */
async function directPrompt(request: string, guide: string, pictures: number) {
  try {
    const { text } = await askText(
      [
        'Write the prompt for an image model that draws exactly what it reads and follows no instructions about the prompt itself.',
        'Describe the one picture the request asks for, then its style in a few sentences taken from the art guide (only what matters for this picture).',
        'Never ask for a style sheet, theme guide, mood board or written text unless the request does. Where the two differ, the request wins.',
        `${pictures} reference picture(s) are attached to the image model; say what to take from them when that is clear.`,
        'Answer with the prompt only, under 120 words.',
        `Request:\n"""\n${request}\n"""`,
        `Art guide:\n"""\n${guide}\n"""`,
      ].join('\n\n'),
      [],
      { quiet: true },
    )
    if (text.trim()) return text.trim()
  } catch (err) {
    if (err instanceof StoppedError) throw err
  }
  return `${request}\n\nStyle for that picture (follow it, do not draw it as a guide or write any of it):\n${guide}`
}

/** One image (optionally from reference images); PNG bytes. A mask makes it an edit. */
export async function generateImage(o: GenerateOptions): Promise<ImageReply> {
  const role: Role = o.mask ? 'imageEdit' : 'image'
  const t = target(role, o.model)
  const { model: _, images, ...req } = o
  let full: ImageRequest = { ...req, images: given(images ?? []) }
  const caps = testOf(t.entry.id)?.caps
  if (full.guide && (t.entry.driver === 'http' || t.entry.driver === 'mcp'))
    full = { ...full, guide: undefined, prompt: await directPrompt(full.prompt, full.guide, Math.min(full.images.length, caps?.maxRefs ?? full.images.length)) }
  const draw = (x: ImageRequest) => t.driver.image(t.entry, t.model, x)
  const r = await limited(t.entry, WHAT[role], () => (caps ? withFallbacks(caps, full, draw) : draw(full)))
  countUsage(r.usage, 1)
  return r
}

/** One 3D model (.glb) from a description, pictures or both. */
export async function generateModel({ model, images, ...req }: Omit<Model3dRequest, 'images'> & { images?: Images; model?: ModelRef }): Promise<Model3dReply & { by: string }> {
  const t = target('model3d', model)
  if (!t.driver.model3d) throw new ProviderError(`${t.entry.name}: that kind of connection makes no 3D models`, 400)
  const r = await limited(t.entry, WHAT.model3d, () => t.driver.model3d!(t.entry, t.model, { ...req, images: given(images ?? []) }))
  countUsage(undefined, 0)
  return { ...r, by: t.entry.name }
}

/** Check a connection and keep the result: only a passed one can hold a role. `spend` ("Test responses") makes real
 *  calls; when nothing answers, what was there before stays. */
export async function testEntry(id: string, spend = false): Promise<TestResult> {
  const e = getEntry(id)
  if (!e) throw new Error('No such connection')
  const none = { json: false, effort: false, maxRefs: 0, mask: false, transparent: false, size: 'none' as const, quality: false, vision: false }
  let result: TestResult
  try {
    result = { ok: true, ...(await driverOf(e).test(e, spend)), at: Date.now() }
  } catch (err) {
    if (err instanceof StoppedError) throw err
    result = { ok: false, detail: (err as Error).message.slice(0, 500), available: [], caps: none, at: Date.now() }
    if (spend) {
      // Trying the responses never takes a working connection away: it stays as the free test leaves it.
      if (!testOf(id)?.ok) await testEntry(id)
      return { ...result, detail: `${result.detail.replace(/\.$/, '')}. The connection is kept as it was.` }
    }
  }
  // The connection may have changed or gone while the test ran: its result is for the old settings.
  if (JSON.stringify(getEntry(id)?.config) === JSON.stringify(e.config)) saveTest(id, result)
  return result
}

/** What "Test responses" sends on this connection: nothing to send, text, also a picture, or also a 3D model. */
export function testCost(e: Entry): TestCost {
  const c = e.config as { ask?: unknown; image?: unknown; model3d?: unknown; check?: unknown }
  const has = (kind: ModelKind) => e.models.some((m) => m.kind === kind)
  // An OpenAI-compatible server has its calls built in.
  const all = e.driver === 'openai'
  if (e.driver === 'http' && c.model3d && !c.check && has('model3d')) return 'model'
  if ((all || c.image) && has('image')) return 'picture'
  return (all || c.ask) && has('text') ? 'text' : ''
}

/** Everything the AI providers dialog shows. No secret is in it. */
export function aiState(): AiState {
  return {
    entries: listEntries().map((e) => ({
      ...e, key: entryKeyState(e), test: testOf(e.id), testCost: testCost(e), note: AI_PRESETS.find((p) => p.id === e.preset)?.note,
      permissions: permissionsOf(e.id),
    })),
    presets: AI_PRESETS.map((p) => ({ id: p.id, name: p.name, driver: p.driver, note: p.note, button: p.button, keyPage: p.keyPage })),
    roles: getSettings().roles,
    status: roleStatus(),
    keychain: keychainAvailable(),
  }
}
