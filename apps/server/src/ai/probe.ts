/** What a connection can do. A plain test reads it from the settings and calls no model; "Test responses" makes one
 *  small real call per kind of model, which also measures it. */
import sharp from 'sharp'
import type { Caps, Entry, ModelKind } from '@studio/core'
import type { AskRequest, ImageReply, ImageRequest } from './driver.ts'
import { ProviderError, StoppedError } from './run.ts'
import { isTransparent } from '../imaging.ts'

const TEST_SIZE = [1536, 1024] as const

export interface Probes {
  /** Text calls take pictures. */
  sees: boolean
  ask(model: string, req: AskRequest): Promise<{ text: string }>
  image(model: string, req: ImageRequest): Promise<ImageReply>
}

export interface Setup {
  /** Which kinds of model have their call set up. */
  calls: Record<ModelKind, boolean>
  /** Text calls take pictures. */
  sees: boolean
  /** Pictures an image call takes. */
  refs: number
  /** Whether a text or image call fills in this placeholder. */
  uses: (name: string) => boolean
  /** The model list, empty when there is none. */
  available: string[]
}

export const notListed = (e: Entry, available: string[]) => {
  const missing = available.length ? e.models.filter((m) => !available.includes(m.id)).map((m) => m.id) : []
  return missing.length ? [`Not in its model list: ${missing.join(', ')}`] : []
}

/** The kinds a plain test passes and what they are taken to do. */
export function fromSettings(e: Entry, s: Setup) {
  const kinds = [...new Set(e.models.map((m) => m.kind))].filter((k) => s.calls[k])
  // Transparency and exact sizes cannot be known without drawing: left off, so both are approximated.
  const caps: Caps = {
    json: s.calls.text,
    effort: s.uses('{effort}'),
    maxRefs: s.refs,
    mask: s.uses('{mask}'),
    transparent: false,
    size: 'none',
    quality: s.uses('{quality}'),
    vision: s.sees,
  }
  return { kinds, caps, said: notListed(e, s.available) }
}

/** Fills in `caps` and returns the kinds that passed, with what happened in words. */
export async function probe(e: Entry, caps: Caps, calls: Partial<Probes>) {
  const kinds: ModelKind[] = []
  const said: string[] = []
  const run = async (kind: ModelKind, what: string, fn: (model: string) => Promise<string>) => {
    const model = e.models.find((m) => m.kind === kind)?.id
    if (!model) return
    try {
      said.push(await fn(model))
      kinds.push(kind)
    } catch (err) {
      if (err instanceof StoppedError) throw err
      said.push(`${what} failed: ${(err as Error).message}`)
    }
  }
  const { ask, image, sees } = calls
  if (ask)
    await run('text', 'Text', async (model) => {
      const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 220, g: 20, b: 20 } } }).png().toBuffer()
      const { text } = await ask(model, {
        prompt: `Reply with only this JSON and nothing else: {"ok": true, "colour": "<${sees ? 'the colour of the attached picture, one word' : 'any colour'}>"}`,
        images: sees ? [{ data: red }] : [],
      })
      try {
        caps.json = !!JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? '').ok
      } catch {
        throw new ProviderError(`it did not answer with JSON: ${text.slice(0, 200)}`, 400)
      }
      caps.vision = !!sees && /\bred\b/i.test(text)
      return `Text works${caps.vision ? ', reads pictures' : ', does not read pictures'}`
    })
  if (image)
    await run('image', 'Images', async (model) => {
      const [w, h] = TEST_SIZE
      const out = await image(model, { prompt: 'A single solid red circle in the middle, nothing else.', images: [], size: `${w}x${h}`, quality: 'low', transparent: true })
      const got = await sharp(out.png).metadata()
      caps.size = got.width === w && got.height === h ? 'exact' : Math.abs(got.width! / got.height! / (w / h) - 1) < 0.05 ? 'aspect' : 'none'
      caps.transparent = await isTransparent(out.png)
      return `Images work${caps.transparent ? '' : ', transparency approximate'}${caps.mask ? '' : ', masks approximate'}`
    })
  return { kinds, said }
}
