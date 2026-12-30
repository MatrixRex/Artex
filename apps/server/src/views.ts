/** Multi-view: the same object seen from the front, left, back and right, made from a card's current image, for
 * making 3D models. Views belong to the card (stack.data.views) but are not versions of it; each
 * records which version it was made from, so the interface can say when they are older than the card.
 */
import sharp from 'sharp'
import { getSettings } from './library.ts'
import { isTransparent } from './imaging.ts'
import type { Project } from './project.ts'
import { queue } from './queue.ts'
import { generateImage, roleRef } from './ai/index.ts'

export const SIDES = ['front', 'left', 'back', 'right'] as const
export type Side = (typeof SIDES)[number]

const SIDE_TEXT: Record<Side, string> = {
  front: 'straight from the front: the camera faces the object\'s front squarely',
  left: "from its left side: the camera has moved 90° around to the object's left and looks straight at that side",
  back: 'from directly behind: the camera has moved 180° around and looks straight at the back',
  right: "from its right side: the camera has moved 90° around to the object's right and looks straight at that side",
}

function viewPrompt(side: Side, label: string, description: string, transparent: boolean) {
  return [
    `Show the exact same object as the attached image${label ? ` ("${label}")` : ''}, seen ${SIDE_TEXT[side]}.`,
    description && `About the object: ${description}.`,
    'This is one view of a turnaround for 3D modelling: camera at the object\'s mid height, no tilt, minimal perspective (close to orthographic), ' +
      'the whole object in frame and centred, filling about the same share of the image as in the attached image.',
    'Keep the design identical: same shapes, proportions, parts, materials, colours, wear and art style. Parts the attached image does not show ' +
      'must follow its design plausibly and stay consistent with it. Do not add, remove or rearrange parts, no props, no ground other than the original\'s.',
    transparent ? 'Isolated object on a fully transparent background.' : 'Same plain background and soft contact shadow as the attached image.',
    'No text, labels, arrows or extra copies.',
  ].filter(Boolean).join(' ')
}

interface ViewPayload {
  stack: string
  side: Side
  /** The card version the view is made from. */
  source: string
  quality?: string
  model?: string
}

export interface StackViews {
  /** Side → image id. */
  images: Partial<Record<Side, string>>
  /** Side → the card version it was made from. */
  from: Partial<Record<Side, string>>
  busy: Side[]
  error: string
}

export function viewsOf(p: Project, stack: string): StackViews {
  const v = p.stack(stack)?.data.views
  return { images: v?.images ?? {}, from: v?.from ?? {}, busy: (v?.busy ?? []) as Side[], error: v?.error ?? '' }
}

function setViews(p: Project, stack: string, fn: (v: StackViews) => void) {
  const v = viewsOf(p, stack)
  fn(v)
  p.updateStack(stack, { data: { views: v } })
  p.touch()
}

queue.register<ViewPayload>('view', {
  async run(p, v) {
    const s = p.stack(v.stack)
    const src = p.image(v.source)
    if (!s || !src) return
    const settings = getSettings()
    const file = p.imagePath(src)
    const transparent = await isTransparent(file)
    const prompt = viewPrompt(v.side, s.label, s.description, transparent)
    const model = roleRef('image', v.model)
    const out = await generateImage({
      prompt, images: [{ data: await sharp(file).png().toBuffer() }],
      model: model, quality: v.quality || settings.quality, transparent,
    })
    const img = await p.addImage({
      data: out.png, op: 'view', parents: [src.id], prompt: `${v.side} view`, resolved: prompt,
      params: { side: v.side, image_model: model, chat_model: roleRef('text'), quality: v.quality, revised_prompt: out.revisedPrompt, usage: out.usage, approximate: out.approximate },
    })
    setViews(p, v.stack, (x) => {
      x.images[v.side] = img.id
      x.from[v.side] = src.id
      x.busy = x.busy.filter((b) => b !== v.side)
      x.error = ''
    })
  },
  fail: (p, v, error) => setViews(p, v.stack, (x) => {
    x.busy = x.busy.filter((b) => b !== v.side)
    x.error = `${v.side}: ${error}`
  }),
})

/** Queue views of the cards' current images (all four sides unless `sides` is given). */
export function makeViews(p: Project, stacks: string[], sides: Side[] = [...SIDES], opts: { quality?: string; model?: string } = {}) {
  const jobs: { type: string; payload: ViewPayload }[] = []
  for (const id of stacks) {
    const s = p.stack(id)
    if (!s?.active_image) continue
    const want = sides.filter((x) => SIDES.includes(x))
    for (const side of want) jobs.push({ type: 'view', payload: { stack: id, side, source: s.active_image, ...opts } })
    setViews(p, id, (x) => {
      x.busy = [...new Set([...x.busy, ...want])]
      x.error = ''
    })
  }
  if (!jobs.length) throw new Error('Select cards with an image')
  queue.enqueue(p, `Views ×${jobs.length}`, 'Views ready', jobs)
  return jobs.length
}

/** Drop one view (or all). */
export function clearViews(p: Project, stack: string, side?: Side) {
  setViews(p, stack, (x) => {
    for (const k of side ? [side] : SIDES) {
      delete x.images[k]
      delete x.from[k]
    }
  })
}
