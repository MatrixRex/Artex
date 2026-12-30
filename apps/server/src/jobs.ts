/** Box jobs: detect, describe (added boxes), and extract (draw a box as the card's picture). */
import fs from 'node:fs'
import { boxStr, caps, hasPoster, parseBox, prompts, type Box, type CardProps } from '@studio/core'
import { drawPiece } from './character.ts'
import { cropBox } from './imaging.ts'
import { getSettings, systemPrompt } from './library.ts'
import { addToFrame, newFrame, stackCardSize, versionCardSize } from './layout.ts'
import type { Project, StackRow } from './project.ts'
import { queue } from './queue.ts'
import { askJson, generateImage, ProviderError, roleRef } from './ai/index.ts'
import { contextText, pickContext } from './context.ts'

type Kind = 'extract'

interface Item {
  id?: string
  label?: string
  description?: string
  category?: string
  detail?: string
  bbox?: number[] | null
  polycount?: number
  size_m?: number
  instances?: number
}

const text = (s: StackRow): prompts.AssetText => ({ id: s.id, label: s.label || s.id, description: s.description })

/** Extract's prompt: its system prompt (Settings) with the card's text filled in. */
function actionPrompt(kind: prompts.ActionKind, s: StackRow, o: Parameters<typeof prompts.actionVars>[2]) {
  return prompts.renderTemplate(systemPrompt(kind), prompts.actionVars(kind, text(s), o))
}

/** The properties the AI gives a detected or described element (its category; 3D numbers come from the 3D metadata
 *  preset). */
function itemProps(d: Item): CardProps {
  return d.category ? { category: String(d.category).slice(0, 40) } : {}
}

/** The image detection runs on: a card's current image (default: the concept). */
function sourceImage(p: Project, imageId?: string) {
  const img = imageId ? p.image(imageId) : p.conceptImage()
  const f = p.imagePath(img)
  if (!img || !f || !fs.existsSync(f)) throw new Error(imageId ? 'That image is gone' : 'Upload a concept image first')
  return { img, file: f }
}

/** The image a card's box is on (a card with no box: the concept). */
function sheetFile(p: Project, s: StackRow) {
  return p.imagePath(s.data.box?.image) || p.imagePath(p.conceptImage())
}

/** The part of the source image a card's box shows (null: no box). */
export async function cropOf(p: Project, s: StackRow): Promise<Buffer | null> {
  const box = parseBox(s.data.box?.rect ?? '')
  const sheet = s.data.box && p.imagePath(s.data.box.image)
  return box && sheet && fs.existsSync(sheet) ? cropBox(sheet, box, 0.04) : null
}

function insertItems(p: Project, items: Item[], source: string, boxes?: Box[]) {
  const ids: string[] = []
  items.forEach((d, i) => {
    const bb = boxes?.[i] ?? (Array.isArray(d.bbox) && d.bbox.length === 4 ? (d.bbox.map(Number) as Box) : null)
    const n = Math.round(Number(d.instances) || 1)
    const description = String(d.description || '')
    ids.push(p.insertStack(d.id || d.label || 'object', {
      kind: 'image',
      label: String(d.label || d.id || ''),
      description: n > 1 ? `${description}${description ? ' ' : ''}(×${n} in the source)` : description,
      data: { box: bb ? { image: source, rect: boxStr(bb.map(Number) as Box) } : undefined, props: itemProps(d) },
    }).id)
  })
  return ids
}

/** New assets go into the source's assets frame (made next to the source the first time). */
function placeAssets(p: Project, source: string, ids: string[]) {
  if (!ids.length) return ids
  const owner = p.stacks().filter((s) => hasPoster(s.kind)).find((s) => s.active_image === source || p.stackImages(s.id).some((i) => i.id === source))
  const frameName = `${owner?.label || 'Image'} · boxes`
  // Frames made before were called "… · assets".
  let frame = p.frames().find((f) => f.name === frameName || f.name === `${owner?.label || 'Image'} · assets`)
  if (!frame) frame = newFrame(p, frameName, Math.min(6, Math.ceil(Math.sqrt(ids.length * 1.5))))
  addToFrame(p, frame.id, ids.map((id) => ({ id, ...stackCardSize(p, p.stack(id)!) })))
  return ids
}

/** A card cut from a box on this source image. */
const belongsTo = (s: StackRow, source: string) => s.data.box?.image === source

// ---------------------------------------------------------------------------
// Detect / describe
// ---------------------------------------------------------------------------

queue.register<{ source?: string }>('detect', {
  async run(p, { source }) {
    const src = sourceImage(p, source)
    const { data } = await askJson<{ assets?: Item[] }>(prompts.detectConceptPrompt(contextText(p), systemPrompt('detect')), [src.file])
    const items = data.assets ?? []
    if (!items.length) throw new ProviderError('No objects detected', 422)
    // Detecting again replaces this source's assets that have no image yet; extracted ones stay.
    p.deleteStacks(p.stacks({ hidden: true }).filter((x) => caps(x.kind).pictureEdits && belongsTo(x, src.img.id) && !x.active_image).map((x) => x.id))
    const made = placeAssets(p, src.img.id, insertItems(p, items, src.img.id))
    p.setMeta('summary', `${items.length} unique objects detected`)
    p.touch()
    return made
  },
})

queue.register<{ boxes: Box[]; source?: string }>('describe', {
  async run(p, { boxes, source }) {
    const src = sourceImage(p, source)
    const crops = await Promise.all(boxes.map((b) => cropBox(src.file, b, 0.02)))
    const { data } = await askJson<{ assets?: Item[] }>(
      prompts.describePrompt(crops.length, contextText(p)),
      [...crops.map((data) => ({ data })), src.file],
    )
    const made = placeAssets(p, src.img.id, insertItems(p, (data.assets ?? []).slice(0, boxes.length), src.img.id, boxes))
    p.touch()
    return made
  },
})

// ---------------------------------------------------------------------------
// Convert: fill in an imported image's information (a single object also gets its 3D properties)
// ---------------------------------------------------------------------------

queue.register<{ stack: string }>('convert', {
  async run(p, { stack }) {
    const s = p.stack(stack)
    const file = s && p.imagePath(s.active_image)
    if (!s || !file) return
    const { data } = await askJson<Item & { single_object?: boolean; tags?: unknown }>(prompts.convertPrompt(contextText(p)), [file])
    const tags = Array.isArray(data.tags) ? data.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 8) : []
    const props = data.single_object ? { ...s.data.props, ...itemProps(data) } : s.data.props
    p.updateStack(stack, {
      label: String(data.label || s.label).slice(0, 80),
      description: String(data.description || s.description),
      busy: false, status: '', error: '',
      data: { tags: [...new Set([...(s.data.tags ?? []), ...tags])], props },
    })
    p.touch()
  },
  fail: (p, { stack }, error) => {
    p.updateStack(stack, { busy: false, status: '', error })
    p.touch()
  },
})

export function runConvert(p: Project, ids: string[]) {
  const targets = ids.map((id) => p.stack(id)).filter((s): s is StackRow => !!s && !!s.active_image && !s.busy)
  if (!targets.length) throw new Error('Select cards with an image')
  for (const s of targets) p.updateStack(s.id, { busy: true, status: 'Reading the image…' })
  p.touch()
  return queue.enqueue(p, 'Convert', '{ok}/{total} converted', targets.map((s) => ({ type: 'convert', payload: { stack: s.id } })), false)
}

/** source: a card id whose current image to detect on (default: the concept). */
export function runDetect(p: Project, sourceStack?: string) {
  const source = sourceStack ? p.stack(sourceStack)?.active_image : undefined
  if (sourceStack && !source) throw new Error('That card has no image')
  sourceImage(p, source)
  return queue.enqueue(p, 'Detect Objects', 'Objects detected: check the boxes', [{ type: 'detect', payload: { source } }])
}

export function runDescribe(p: Project, boxes: Box[], sourceStack?: string) {
  const source = sourceStack ? p.stack(sourceStack)?.active_image : undefined
  sourceImage(p, source)
  const valid = boxes.filter((b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite))
  if (!valid.length) throw new Error('No boxes')
  queue.enqueue(p, 'Add Objects', '{ok}/{total}: new objects added', [{ type: 'describe', payload: { boxes: valid, source } }], false)
  return valid.length
}

// ---------------------------------------------------------------------------
// Image jobs
// ---------------------------------------------------------------------------

interface ImagePayload {
  stack: string
  /** Always 'extract' now ('refine' and 'solid' jobs queued before the presets fail with a pointer to them). */
  kind: Kind | 'refine' | 'solid'
  /** The artist's instructions. */
  note?: string
}

const failStack = (p: Project, { stack }: { stack: string }, error: string) => {
  p.updateStack(stack, { busy: false, error })
  p.touch()
}

const NOW_A_PRESET = 'Redo, Make Solid and the AI check are prompt presets now: run them from the card menu (Presets)'

queue.register<ImagePayload>('image', {
  async run(p, { stack, kind, note = '' }) {
    const s = p.stack(stack)
    if (!s) return
    if (kind !== 'extract') throw new Error(NOW_A_PRESET)
    // A piece of a split character is drawn again as its own thing: the T-pose body, or the part alone (character.ts).
    if (s.data.character) return drawPiece(p, stack, { note })
    const g = getSettings()
    const crop = await cropOf(p, s)
    const sheet = sheetFile(p, s)
    if (!sheet) throw new Error('No box or concept to extract from')
    const prompt = actionPrompt('extract', s, { fromCrop: !!crop, note })
    const ctx = await pickContext(p, { kinds: ['extract'], stack, prompt: [s.label, s.description, note].filter(Boolean).join('. ') })
    const imageModel = roleRef('image')
    const out = await generateImage({
      prompt, images: [...(crop ? [{ data: crop }, sheet] : [sheet]), ...ctx.refs], model: imageModel, quality: g.quality, transparent: false, opaque: true, guide: ctx.guide,
    })
    const img = await p.addImage({
      data: out.png, op: 'extract', stack, parents: [s.data.box?.image || p.conceptImage()!.id], prompt: note, resolved: prompt,
      params: { chat_model: roleRef('text'), image_model: imageModel, quality: g.quality, transparent: false, context: ctx.used.length ? ctx.used : undefined, revised_prompt: out.revisedPrompt, usage: out.usage, approximate: out.approximate },
    })
    // The card takes the new picture's shape (the box's crop is usually another shape), keeping its centre.
    const cur = p.stack(stack)!
    const size = versionCardSize(img)
    const x = cur.x != null && cur.w ? cur.x + (cur.w - size.w) / 2 : cur.x
    p.updateStack(stack, { busy: false, error: '', active_image: img.id, ...size, x })
    p.touch()
  },
  fail: failStack,
})

// An AI check queued before the presets.
queue.register<{ stack: string }>('analyze', {
  run() {
    throw new Error(NOW_A_PRESET)
  },
  fail: failStack,
})

/** Extract: draw each card's box (or, with no box, the card from the concept) as its picture. */
export function runExtract(p: Project, ids: string[], note = '') {
  const targets = ids.map((id) => p.stack(id)).filter((s): s is StackRow => !!s && !s.busy)
  if (!targets.length) throw new Error('Nothing to do')
  for (const s of targets) p.updateStack(s.id, { busy: true, error: '' })
  p.touch()
  return queue.enqueue(p, 'Extract', '{ok}/{total} extracted images ready: review them',
    targets.map((s) => ({ type: 'image', payload: { stack: s.id, kind: 'extract', note: note.trim() } satisfies ImagePayload })))
}
