/** Composite: cards layered on top of each other on the board become one new picture. The bottom card is the base (the
 *  new picture has its size); the others are pasted onto it where they sit on the board, which makes a new card (its
 *  first version, the flattened layers). Then the normal masked edit (Inpaint, with the agent: it looks at the picture,
 *  writes the instruction and checks the result) runs over the layers and the ground around them, so they get the
 *  scene's light and cast shadows while the rest of the base stays as it was. Nothing on the cards changes. */
import sharp from 'sharp'
import { runEdit } from './edit.ts'
import { cardSize, placeBeside } from './layout.ts'
import { getSettings } from './library.ts'
import type { ImageRow, Project } from './project.ts'

/** A rectangle on the board (page units). */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Layers, bottom first: the card and where its picture sits on the board. */
export interface CompositeRequest {
  layers: { stack: string; rect: Rect }[]
  /** The artist's notes ("sun from the left", "it stands on the sand"). */
  text?: string
  quality?: string
  model?: string
}

const MAX_LAYERS = 8

const ASK =
  'Separate pictures (layers) were pasted onto this scene as flat cut-outs: they have no matching light and cast no shadows. ' +
  'Make them belong in the scene. Light each pasted layer by the scene\'s light (where the sun or main light is, its colour ' +
  'and hardness, the sky and ambient colour): shading on the sides facing away, highlights and rim light on the sides ' +
  'facing it, bounce and ambient colour, the scene\'s colour grade. Add the shadows they cast: a dark contact shadow where ' +
  'each touches the ground or a surface, and a clearly visible cast shadow falling away from the light with the right ' +
  'direction, length, softness and colour, following the surfaces it falls on, in the style of the shadows already in the ' +
  'picture; occlusion where it meets other things. Layers that overlap each other light and shadow each other too. Keep ' +
  'each layer\'s design, pose, size and position exactly as they are, and change nothing else in the scene.'

/** The layers pasted onto the base (each scaled to where its picture sits on the board relative to the base's), and the
 *  mask of what may change: the layers and the ground around them, grown in proportion to each layer's size, where its
 *  shadow can fall. The mask is a picture whose alpha is opaque where the model may redraw. */
async function paste(baseFile: string, W: number, H: number, baseRect: Rect, layers: { file: string; rect: Rect }[]) {
  const parts: sharp.OverlayOptions[] = []
  const plane = new Uint8Array(W * H)
  for (const l of layers) {
    const x = Math.round(((l.rect.x - baseRect.x) / baseRect.w) * W)
    const y = Math.round(((l.rect.y - baseRect.y) / baseRect.h) * H)
    const w = Math.max(1, Math.min(16384, Math.round((l.rect.w / baseRect.w) * W)))
    const h = Math.max(1, Math.min(16384, Math.round((l.rect.h / baseRect.h) * H)))
    // Only the part inside the base.
    const left = Math.max(0, -x), top = Math.max(0, -y)
    const width = Math.min(w, W - x) - left, height = Math.min(h, H - y) - top
    if (width < 1 || height < 1) continue
    const input = await sharp(l.file).ensureAlpha().resize(w, h, { fit: 'fill' }).extract({ left, top, width, height }).png().toBuffer()
    parts.push({ input, left: x + left, top: y + top })
    // This layer's silhouette on the whole picture, grown (blur then cut low: about 2.6 sigma outward).
    const a = await sharp(input).extractChannel(3).raw().toBuffer()
    const own = Buffer.alloc(W * H)
    for (let r = 0; r < height; r++) a.copy(own, (y + top + r) * W + x + left, r * width, (r + 1) * width)
    const reach = Math.max(24, Math.round(Math.max(w, h) * 0.45))
    const grown = await sharp(own, { raw: { width: W, height: H, channels: 1 } }).blur(Math.min(1000, reach / 2.6)).threshold(8).extractChannel(0).raw().toBuffer()
    for (let i = 0; i < plane.length; i++) if (grown[i] > plane[i]) plane[i] = grown[i]
  }
  if (!parts.length) throw new Error('No layer is on top of the bottom card: move them over it')
  const rgba = Buffer.alloc(W * H * 4, 255)
  for (let i = 0; i < plane.length; i++) rgba[i * 4 + 3] = plane[i]
  return {
    flat: await sharp(baseFile).ensureAlpha().composite(parts).png().toBuffer(),
    mask: await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer(),
  }
}

/** Flatten the layers into a new card, then edit the layers' area for light and shadows. Returns the new card. */
export async function runComposite(p: Project, r: CompositeRequest) {
  const layers = (r.layers ?? []).map((l) => ({ ...l, s: p.stack(l.stack) })).filter((l) => l.s?.active_image)
  if (layers.length < 2) throw new Error('Select at least two cards with a picture: a background and something on top of it')
  if (layers.length > MAX_LAYERS) throw new Error(`A composite takes up to ${MAX_LAYERS} layers; select fewer`)
  const busy = layers.find((l) => l.s!.busy)
  if (busy) throw new Error(`${busy.s!.label || busy.s!.id} is still working`)
  const ok = (q: Rect) => [q.x, q.y, q.w, q.h].every(Number.isFinite) && q.w > 0 && q.h > 0
  if (!layers.every((l) => ok(l.rect))) throw new Error('Could not read where the layers sit on the board')
  const base = layers[0].s!
  const imgs = layers.map((l) => p.image(l.s!.active_image) as ImageRow)
  const { w: W, h: H } = imgs[0]
  const { flat, mask } = await paste(p.imagePath(imgs[0]), W, H, layers[0].rect, layers.slice(1).map((l, i) => ({ file: p.imagePath(imgs[i + 1]), rect: l.rect })))

  const card = p.insertStack(`${base.id}_composite`, { kind: 'image', label: `${base.label || 'Image'} composite`.slice(0, 80), origin: base.id })
  const first = await p.addImage({
    data: flat, op: 'composite', stack: card.id, parents: imgs.map((i) => i.id), prompt: 'Layers flattened',
    params: { composite: layers.map((l) => l.stack) },
  })
  placeBeside(p, base.id, [{ id: card.id, ...cardSize(first.w, first.h) }])
  p.updateStack(card.id, { active_image: first.id })
  p.touch()
  const notes = (r.text ?? '').trim()
  await runEdit(p, {
    stack: card.id, kind: 'inpaint', agent: true, text: notes ? `${ASK}\nThe artist said: ${notes}` : ASK,
    mask: `data:image/png;base64,${mask.toString('base64')}`, quality: r.quality || getSettings().quality, model: r.model,
  })
  return card.id
}
