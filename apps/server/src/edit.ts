/** Editing a card's current image: every result is a new version in the same stack (nothing is overwritten).
 *
 *   edit       instruction applied to the whole image
 *   marks      the artist's drawn marks / notes on the canvas, followed and not drawn
 *   inpaint    brushed mask: native mask edit of each brushed spot zoomed in (zoomRegions), then pasted back through a
 *              feathered mask so the rest is untouched
 *   extend     outpaint into new border space (same mask route)
 *   remove_bg  isolate the subject on transparency
 *   restyle    redrawn in the styles picked in the bar: same subject, design and composition
 * Local (no AI): upscale, crop. Also: branch a version into a new card, run a version's generation again.
 */
import sharp from 'sharp'
import { ASPECTS, aspectRatio, assemblePrompt, kindSpec, type Aspect } from '@studio/core'
import { cardSize, placeBeside, versionCardSize } from './layout.ts'
import { closestAspect, optAspect, SEAMLESS_TEXTURE, type GenPayload } from './gen.ts'
import { fitAspect, isTransparent, sizeForRatio } from './imaging.ts'
import { getPresets, getSettings, systemPrompt } from './library.ts'
import type { ImageOp, ImageRow, Project } from './project.ts'
import { queue } from './queue.ts'
import { askJson, generateImage, stopRequested, StoppedError, roleRef } from './ai/index.ts'
import { cropOf } from './jobs.ts'
import { alignAnswer, clearHaze, seamCutMask } from './align.ts'
import { expandPresets, presetFlags, resolveRefs } from './refs.ts'
import { modeOf, runAnswer, runProperties, withNoteText } from './presetRun.ts'
import { startAnswer } from './chat.ts'
import { runSlidesEdit } from './slides.ts'
import { REPAINT_FLAT, runVectorize, svgNotes, vectorJobs, vectorPatch, type VectorEditPayload } from './vectorAI.ts'
import { contextBlock } from './context.ts'

export type EditKind = 'edit' | 'marks' | 'inpaint' | 'extend' | 'remove_bg' | 'seamless' | 'restyle'

interface EditPayload {
  stack: string
  kind: EditKind
  source: string // image id
  text: string
  styles: string[]
  quality: string
  model?: string
  marks?: string // image id: the source with marks painted on
  mask?: string // image id: white where the artist painted (inpaint) / the new border (extend), transparent elsewhere
  padded?: string // image id: the source on its extended canvas (extend)
  /** kind 'extend': the new canvas and how much was added on each side, for the prompt. */
  area?: string
  /** Optional target aspect ratio for the edited image. */
  aspect?: Aspect
  /** Agent edit: `text` is the artist's short request; the vision model writes the instruction (and checks the result). */
  agent?: boolean
  /** kind 'extend': use the model's whole redrawn picture (fully consistent, but the original is redrawn too) instead
   *  of stitching it to the original and repairing the join. */
  redraw?: boolean
  /** kind 'extend': where the original sits on the new canvas, and which sides grew (for the seam cut). */
  box?: { left: number; top: number; width: number; height: number }
  sides?: ('left' | 'right' | 'top' | 'bottom')[]
  /** kind 'extend' on a plain background: its colour; the new space that is background is made exactly this colour. */
  plainBg?: [number, number, number]
  /** Keep only this part of the result (seamless: the tile inside its wrapped margin). */
  cropTo?: { left: number; top: number; width: number; height: number }
  /** Pasted reference cards: their images, attached after the image being edited (and the colour reference). */
  refImages?: string[]
  /** The text as the artist sees it (references as @label); `text` is the version sent to the model. */
  display?: string
  /** The text as typed, chips included (for putting it back in the bar). */
  input?: string
  /** From prompt presets: attach the original as a colour reference; keep the original outline on transparent images. */
  attachOriginal?: boolean
  /** kind 'inpaint' on a vector card: the result replaces only the painted part's shapes (vectorPatch). */
  vector?: boolean
  keepOutline?: boolean
  /** Re-prompt metadata: which version this was rewritten from, the user's change request, and the previous prompt. */
  reprompt?: { from: string; request: string; previous: string; thinking?: string }
}

/** Edits whose prompt is fixed here; the others (remove_bg, seamless, restyle) use their system prompt (Settings). */
const TEMPLATES: Record<'edit' | 'marks' | 'inpaint' | 'extend', string> = {
  edit: 'Edit the attached image as instructed. Keep everything the instructions do not ask to change the same: subject identity, and (unless asked) composition, framing, art style, colours and lighting.',
  marks:
    'The artist drew coloured marks and notes on the attached image: follow them (they point at what to change), and do not draw the marks themselves in the result. Keep everything they do not point at the same.',
  inpaint: 'Change only the masked area as instructed and blend it seamlessly into the rest of the image: same art style, lighting, perspective and level of detail.',
  extend:
    'Outpaint: the attached picture sits inside a larger canvas, and everything around it is empty (transparent). Fill the WHOLE ' +
    'canvas edge to edge: continue the scene out into every empty area so the result is one complete picture at the new size. ' +
    'Keep the existing part exactly as it is. Match its art style, lighting, colours, perspective, horizon and level of detail, and ' +
    'continue the objects and surfaces that run into the edges. No empty, transparent or blank areas, no borders, frames, ' +
    'vignettes or visible seams, and do not shrink, move or repeat the original picture.',
}

/** Second pass of an extend: the join between the original and the new part, redrawn so shapes run through it. */
const REPAIR_JOIN =
  'Two parts of one picture were joined along the masked band, and some outlines, edges and surfaces do not line up ' +
  'there (steps, notches, zigzags, doubled or broken edges). Redraw only the masked band so every edge, outline, line and ' +
  'surface runs through it continuously and naturally, in the direction it has on both sides, as if it had been painted ' +
  'in one go. Keep everything outside the band exactly as it is, with the same style, colours, lighting and detail. A ' +
  'transparent background stays transparent.'

/** Extend for an isolated subject on transparency: only the subject grows, the new space stays transparent. */
const EXTEND_ISOLATED =
  'The attached picture is an isolated subject on a transparent background, placed inside a larger transparent canvas. ' +
  'Keep the background fully transparent everywhere: the new space stays empty and transparent, except where the subject ' +
  'itself is cut off by the old edges of the picture; continue only those cut-off parts, at the same scale and position, ' +
  'so the subject is complete. Keep the existing part exactly as it is and match its style, lighting, colours and detail. ' +
  'No sky, clouds, scenery, ground, floor, shadow, glow or backdrop; do not shrink, move or repeat the subject.'

const OP: Record<EditKind, ImageOp> = { edit: 'edit', marks: 'edit', inpaint: 'inpaint', extend: 'edit', seamless: 'edit', remove_bg: 'remove_bg', restyle: 'edit' }


/** The model always answers with a roughly square image. Edits are sent padded to a square (centred, transparent)
 *  and the same region is cut back out of the answer, so the result lines up with the original pixel for pixel. */
async function toSquare(file: string | Buffer, w: number, h: number) {
  const side = Math.max(w, h)
  const left = Math.floor((side - w) / 2), top = Math.floor((side - h) / 2)
  const buf = await sharp(file).resize(w, h, { fit: 'fill' }).ensureAlpha()
    .extend({ left, top, right: side - w - left, bottom: side - h - top, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
  return { buf, side, box: { left, top, width: w, height: h } }
}

async function fromSquare(result: Buffer, side: number, box: { left: number; top: number; width: number; height: number }) {
  return sharp(await sharp(result).resize(side, side, { fit: 'fill' }).png().toBuffer()).extract(box).png().toBuffer()
}

/** API mask from a painted mask, on the square canvas: opaque where the image stays, transparent where it may change. */
async function apiMask(paint: string | Buffer, w: number, h: number, side: number, box: { left: number; top: number }) {
  const a = await sharp(paint).resize(w, h, { fit: 'fill' }).ensureAlpha().extractChannel(3).raw().toBuffer()
  const rgba = Buffer.alloc(side * side * 4, 255) // the padding is "keep"
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba[((y + box.top) * side + x + box.left) * 4 + 3] = 255 - a[y * w + x]
  return sharp(rgba, { raw: { width: side, height: side, channels: 4 } }).png().toBuffer()
}

/** Whether a good part (a quarter) of the painted area is clear in the picture. */
async function clearUnder(file: string, paint: string) {
  const { width: w, height: h } = await sharp(file).metadata()
  const [a, m] = await Promise.all([
    sharp(file).ensureAlpha().extractChannel(3).raw().toBuffer(),
    sharp(paint).resize(w!, h!, { fit: 'fill' }).ensureAlpha().extractChannel(3).raw().toBuffer(),
  ])
  let painted = 0, clear = 0
  for (let i = 0; i < m.length; i++) if (m[i] > 127) (painted++, a[i] < 128 && clear++)
  return painted > 0 && clear / painted > 0.25
}

type Box = { left: number; top: number; width: number; height: number }
const MAX_SPOTS = 4

/** Inpaint zooms in: the model gets only the brushed part and room around it, scaled up, when that is well under the
 *  whole picture. A small prop then fills the model's frame instead of a few dozen pixels of it, and it keeps the
 *  prop's size, place and angle far better. Spots brushed far apart (their parts do not overlap) get a part each, one
 *  render each. The parts, in the picture's pixels (W x H), or null for the whole picture. */
async function zoomRegions(paint: string, W: number, H: number): Promise<Box[] | null> {
  const a = await sharp(paint).resize(W, H, { fit: 'fill' }).ensureAlpha().extractChannel(3).raw().toBuffer()
  // Brushed cells of a coarse grid, joined into spots (8 neighbours, so a stroke with small gaps stays one spot).
  const cell = Math.max(1, Math.ceil(Math.max(W, H) / 256))
  const GW = Math.ceil(W / cell), GH = Math.ceil(H / cell)
  const g = new Uint8Array(GW * GH)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (a[y * W + x] > 12) g[((y / cell) | 0) * GW + ((x / cell) | 0)] = 1
  const spots: number[][] = []
  const seen = new Uint8Array(GW * GH)
  for (let i = 0; i < g.length; i++) {
    if (!g[i] || seen[i]) continue
    let x0 = GW, y0 = GH, x1 = -1, y1 = -1
    const todo = [i]
    seen[i] = 1
    while (todo.length) {
      const j = todo.pop()!, x = j % GW, y = (j / GW) | 0
      x0 = Math.min(x0, x), x1 = Math.max(x1, x), y0 = Math.min(y0, y), y1 = Math.max(y1, y)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy, n = ny * GW + nx
          if (nx >= 0 && ny >= 0 && nx < GW && ny < GH && g[n] && !seen[n]) (seen[n] = 1, todo.push(n))
        }
    }
    spots.push([x0 * cell, y0 * cell, Math.min(W, (x1 + 1) * cell) - 1, Math.min(H, (y1 + 1) * cell) - 1])
  }
  if (!spots.length) return null
  // Room around the brushing for the model to read the floor, light and the props next to it (whose camera angle a
  // new object has to match); square where the picture allows.
  const part = ([x0, y0, x1, y1]: number[]): Box => {
    const big = Math.max(x1 - x0 + 1, y1 - y0 + 1)
    const side = big + 2 * Math.max(32, Math.round(big * 0.75))
    const width = Math.min(W, side), height = Math.min(H, side)
    const at = (c: number, size: number, max: number) => Math.max(0, Math.min(max - size, Math.round(c - size / 2)))
    return { left: at((x0 + x1) / 2, width, W), top: at((y0 + y1) / 2, height, H), width, height }
  }
  const meets = (p: Box, q: Box) => p.left < q.left + q.width && q.left < p.left + p.width && p.top < q.top + q.height && q.top < p.top + p.height
  // Spots whose parts overlap share one part, so no part shows another spot's brushing.
  for (let joined = true; joined; ) {
    joined = false
    for (let i = 0; i < spots.length && !joined; i++)
      for (let j = i + 1; j < spots.length && !joined; j++)
        if (meets(part(spots[i]), part(spots[j]))) {
          const [p, q] = [spots[i], spots[j]]
          spots[i] = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[2], q[2]), Math.max(p[3], q[3])]
          spots.splice(j, 1)
          joined = true
        }
  }
  // Too many spots for a render each: one part around them all.
  const parts = spots.length > MAX_SPOTS
    ? [part([Math.min(...spots.map((b) => b[0])), Math.min(...spots.map((b) => b[1])), Math.max(...spots.map((b) => b[2])), Math.max(...spots.map((b) => b[3]))])]
    : spots.map(part)
  return parts.some((b) => Math.max(b.width, b.height) > Math.max(W, H) * 0.75) ? null : parts
}

/** The whole picture with `zoom` outlined in magenta (long side at most 1024 px): sent with a zoomed part so the model
 *  keeps the scene's camera angle, perspective and light, which a close-up of a few props does not show. */
async function zoomContext(base: string, W: number, H: number, zoom: Box) {
  const k = Math.min(1, 1024 / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k)
  const t = Math.max(2, Math.round(Math.max(w, h) / 200))
  const box = { x: Math.round(zoom.left * k) + t / 2, y: Math.round(zoom.top * k) + t / 2, w: Math.max(1, Math.round(zoom.width * k) - t), h: Math.max(1, Math.round(zoom.height * k) - t) }
  const line = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" fill="none" stroke="#ff00ff" stroke-width="${t}"/></svg>`)
  return sharp(await sharp(base).resize(w, h, { fit: 'fill' }).flatten({ background: '#ffffff' }).png().toBuffer()).composite([{ input: line }]).png().toBuffer()
}

/** The model's zoomed answers for `zooms`, put back in place on the whole picture (outside them, the picture as it was). */
async function unzoom(base: string, answers: Buffer[], paint: string, W: number, H: number, zooms: Box[]) {
  const out = await sharp(base).resize(W, H, { fit: 'fill' }).ensureAlpha().raw().toBuffer()
  for (const [i, zoom] of zooms.entries()) {
    const part = (f: string) => sharp(f).resize(W, H, { fit: 'fill' }).ensureAlpha().extract(zoom).png().toBuffer()
    const back = await sharp(answers[i]).resize(zoom.width, zoom.height, { fit: 'fill' }).ensureAlpha().png().toBuffer()
    const lined = await sharp(await alignAnswer(await part(base), back, await part(paint), zoom.width, zoom.height)).ensureAlpha().raw().toBuffer()
    for (let y = 0; y < zoom.height; y++) lined.copy(out, ((zoom.top + y) * W + zoom.left) * 4, y * zoom.width * 4, (y + 1) * zoom.width * 4)
  }
  return sharp(out, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer()
}

/** Paste the model's result back onto the original through the painted mask, feathered outward: all of the brushing
 *  is the result (a feather centred on its edge let the old picture show through inside it, a faded ghost of what was
 *  replaced), fading into the original just outside it. `overOriginal`: the result is
 *  laid over the original (where it is clear the original shows), not mixed with it (a clear result clears the picture). */
async function blendThroughMask(original: string | Buffer, result: Buffer, paint: string | Buffer, w: number, h: number, featherFrac = 0.012, overOriginal = false) {
  const feather = Math.max(2, Math.round(Math.max(w, h) * featherFrac))
  const [o, r, m] = await Promise.all([
    sharp(original).resize(w, h, { fit: 'fill' }).ensureAlpha().raw().toBuffer(),
    sharp(result).resize(w, h, { fit: 'fill' }).ensureAlpha().raw().toBuffer(),
    sharp(paint).resize(w, h, { fit: 'fill' }).ensureAlpha().extractChannel(3).blur(feather).raw().toBuffer(),
  ])
  const out = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    const t = Math.min(1, (2 * m[i]) / 255) * (overOriginal ? r[i * 4 + 3] / 255 : 1)
    for (let c = 0; c < 4; c++) out[i * 4 + c] = Math.round(o[i * 4 + c] * (1 - t) + r[i * 4 + c] * t)
    if (overOriginal) out[i * 4 + 3] = Math.max(o[i * 4 + 3], out[i * 4 + 3])
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()
}

/** In the new space, pixels close to the plain background colour become exactly that colour (no tint or haze). */
async function snapBackground(png: Buffer, paint: string | Buffer, w: number, h: number, bg: [number, number, number]) {
  const [d, m] = await Promise.all([
    sharp(png).ensureAlpha().raw().toBuffer(),
    sharp(paint).resize(w, h, { fit: 'fill' }).ensureAlpha().extractChannel(3).raw().toBuffer(),
  ])
  for (let i = 0; i < w * h; i++) {
    if (m[i] < 250) continue // the original and the blend band stay as they are
    const dist = Math.max(Math.abs(d[i * 4] - bg[0]), Math.abs(d[i * 4 + 1] - bg[1]), Math.abs(d[i * 4 + 2] - bg[2]))
    if (dist > 28) continue
    const t = dist <= 14 ? 1 : (28 - dist) / 14 // soft towards the subject's own edge
    for (let c = 0; c < 3; c++) d[i * 4 + c] = Math.round(d[i * 4 + c] * (1 - t) + bg[c] * t)
  }
  return sharp(d, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()
}

/** The colour along the image's edges on the given sides, when they are one plain colour (a studio background). */
async function plainEdgeColour(file: string, sides: ('left' | 'right' | 'top' | 'bottom')[]) {
  const { data: d, info } = await sharp(file).resize(256, 256, { fit: 'inside' }).flatten({ background: '#ffffff' }).raw().toBuffer({ resolveWithObject: true })
  const w = info.width, h = info.height, ring = Math.max(2, Math.round(Math.min(w, h) * 0.02))
  const px: number[][] = []
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const on = (sides.includes('left') && x < ring) || (sides.includes('right') && x >= w - ring) || (sides.includes('top') && y < ring) || (sides.includes('bottom') && y >= h - ring)
      if (on) px.push([d[(y * w + x) * 3], d[(y * w + x) * 3 + 1], d[(y * w + x) * 3 + 2]])
    }
  if (!px.length) return null
  // Most of each edge must be the background (the subject may run off an edge: those pixels are left out).
  const med = [0, 1, 2].map((c) => px.map((p) => p[c]).sort((a, b) => a - b)[px.length >> 1])
  const near = px.filter((p) => Math.max(...p.map((v, c) => Math.abs(v - med[c]))) < 16)
  return near.length / px.length > 0.6 ? (med as [number, number, number]) : null
}

/** The result's colours with the original's alpha channel (same size). */
async function keepSilhouette(result: Buffer, original: string, w: number, h: number) {
  const [rgb, alpha] = await Promise.all([
    sharp(result).resize(w, h, { fit: 'fill' }).removeAlpha().raw().toBuffer(),
    sharp(original).resize(w, h, { fit: 'fill' }).ensureAlpha().extractChannel(3).raw().toBuffer(),
  ])
  const out = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    out[i * 4] = rgb[i * 3]
    out[i * 4 + 1] = rgb[i * 3 + 1]
    out[i * 4 + 2] = rgb[i * 3 + 2]
    out[i * 4 + 3] = alpha[i]
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()
}

/** Prompt presets that attach the original: the card's crop of its source box, or its first version. */
async function colorReference(p: Project, e: EditPayload): Promise<{ data: Buffer }[]> {
  if (!e.attachOriginal) return []
  const s = p.stack(e.stack)!
  const crop = await cropOf(p, s)
  if (crop) return [{ data: crop }]
  const first = p.stackImages(s.id)[0]
  if (!first || first.id === e.source) throw new Error('No original to match: this is the first version')
  return [{ data: await sharp(p.imagePath(first)).png().toBuffer() }]
}

function finish(p: Project, stack: string, img: ImageRow) {
  const s = p.stack(stack)!
  const size = versionCardSize(img)
  const x = s.x != null && s.w ? s.x + (s.w - size.w) / 2 : s.x
  p.updateStack(stack, { active_image: img.id, busy: false, status: '', error: '', ...size, x })
  p.touch()
}

/** The band around the cut between the original and the new part (a mask, opaque in the band), only where there is
 *  something to join: over empty transparent background the model just smears colour into the band. */
async function joinBand(cut: Buffer, stitched: Buffer, W: number, H: number) {
  const sigma = Math.max(3, Math.round(Math.max(W, H) * 0.012))
  const [a, subject] = await Promise.all([
    sharp(cut).ensureAlpha().extractChannel(3).blur(sigma).raw().toBuffer(),
    // The subject, grown a little (its soft edge is part of the join too).
    sharp(stitched).ensureAlpha().extractChannel(3).blur(sigma).raw().toBuffer(),
  ])
  const rgba = Buffer.alloc(W * H * 4, 255)
  for (let i = 0; i < W * H; i++) rgba[i * 4 + 3] = a[i] > 6 && a[i] < 249 && subject[i] > 24 ? 255 : 0
  return sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer()
}

/** A picture small enough for the vision model to look at quickly (it does not need full resolution). */
export async function visionImage(file: string | Buffer) {
  return { data: await sharp(file).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).png().toBuffer() }
}

/** What the agent knows about the card and the project, for its prompts. */
function agentContext(p: Project, stack: string) {
  const s = p.stack(stack)
  return [
    s?.label && `The card is "${s.label}"${s.description ? `: ${s.description}` : ''}.`,
    contextBlock(p),
  ]
    .filter(Boolean)
    .join(' ')
}

type Pad = { left: number; right: number; top: number; bottom: number }

/** How much canvas to add per side (fractions of the width / height), from a model's answer; null when none. */
function readPad(v: unknown): Pad | null {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const f = (k: string) => Math.max(0, Math.min(1.5, Number(o[k]) || 0))
  const pad = { left: f('left'), right: f('right'), top: f('top'), bottom: f('bottom') }
  return Object.values(pad).some((x) => x >= 0.02) ? pad : null
}

const padText = (pad: Pad) =>
  (['top', 'bottom', 'left', 'right'] as const).filter((k) => pad[k] >= 0.02).map((k) => `${k} ${Math.round(pad[k] * 100)}%`).join(', ')

interface AgentPlan {
  action?: 'edit' | 'texture' | 'extract' | 'extend' | 'answer' | 'vector'
  title?: string
  /** vector only: 'icon' (an SVG drawn from the picture) or 'trace' (the picture itself traced into shapes). */
  vector?: 'icon' | 'trace'
  aspect?: Aspect
  thinking?: string
  prompt?: string
  check?: string
  extend?: Pad
}

/** Agent edit, step 1: look at the image, work out what the short request means for it, write the edit instruction. */
async function agentPlan(p: Project, e: EditPayload, srcFile: string, refFiles: string[]) {
  const hasMarks = e.kind === 'marks' && !!e.marks
  const src = p.image(e.source)
  const curAspect = src ? closestAspect(src.w / src.h) : '1:1'
  const { data } = await askJson<AgentPlan>(
    `You are a senior game artist driving an image-editing model for a colleague. Image 1 is the image to edit (currently ${src ? `${src.w}×${src.h} px, aspect ${curAspect}` : curAspect})${hasMarks ? ', with coloured marks and notes drawn on it by the artist pointing at what to change' : ''}` +
      (refFiles.length ? '; the other images are references the request names' : '') +
      `. ${agentContext(p, e.stack)}\n` +
      svgNotes(p, [e.source, ...(e.refImages ?? [])]) +
      (e.text ? `The artist asked, in their own words: "${e.text}"\n` : 'The artist drew marks and notes on the image (follow what they point to).\n') +
      'Decide first: do they TELL you to change the picture, or do they want WORDS? A question ("how can we improve ' +
      'this?", "what would make it read better?", "is the contrast strong enough?", "why does it look flat?"), a request ' +
      'for a review, critique, feedback, advice, ideas, options, a description, names or prompt text, or feedback they ' +
      'pass on and ask you to think about: that is words, even when it is about improving the picture. Then do not edit: ' +
      'answer with action "answer" and leave "prompt" and "check" empty (the answer itself is written separately). Only ' +
      'an instruction to change it ("make it brighter", "improve the contrast", "fix the barrel so it stands out") is an ' +
      'edit. When you are not sure, answer: words cost nothing, an unwanted edit does.\n' +
      'For an edit, look closely at the image: subject, design, materials, colours, lighting, view, framing and style. Work out what ' +
      'the request means for THIS image, and if it is vague, make the choice a good artist would that fits the picture. Then ' +
      'write the instruction for the editing model: concrete and visual; point at things by where they are and how they look; ' +
      'describe the new look (shape, material, colour, light); say what must stay exactly as it is (everything not asked to ' +
      'change). No text, labels or logos unless asked. 40-130 words.' +
      (hasMarks ? ' Follow what the drawn marks and notes point to, and tell the editing model not to draw the marks or notes themselves in the result.' : '') +
      '\n' +
      'One exception: when the artist asks for a texture or material taken from the image (e.g. "extract the ground as a ' +
      'seamless texture", "make a tileable texture of this wall"), do not edit the picture: answer with action "texture" and ' +
      'write a prompt for a NEW image of only that surface, as a flat, seamless, tileable texture seen straight on: describe ' +
      'its material exactly as it looks in the image (colours, materials, pattern, scale of its details, wear, wetness, ' +
      'debris), with no objects, characters, perspective or lighting from the scene. 40-110 words.\n' +
      'Extract versus isolate: when the artist asks to EXTRACT an object, character or element from the image ("extract the ' +
      'chest", "extract the hero"), do not edit this picture: answer with action "extract" and write a prompt for a NEW image ' +
      'of only that element on a fully transparent background, as it looks in the image (shape, view, materials, colours, ' +
      'light, style), nothing else in frame; 30-100 words; "title" is its 2-4 word name. When they ask to ISOLATE it, that is ' +
      'an edit of this picture: keep only that element and remove everything else (background transparent), in the same view ' +
      'and scale. (Textures taken from a surface stay "texture", below.)\n' +
      'Second exception: when the artist wants to see more than the frame shows (the subject is cut off by the edges and ' +
      'they ask to see all of it, the full picture, zoom out, uncrop, make room around it), do NOT redraw the picture inside ' +
      'the same frame (that squashes or shrinks it): answer with action "extend". In "extend", say how much new canvas to ' +
      'add on each side, as a fraction of the current width (left, right) or height (top, bottom), only on the sides where ' +
      'something is cut off or room is wanted, and enough for the whole subject plus a small margin: estimate how much of ' +
      'it is hidden past each edge (e.g. 0.7 at the bottom when the lower part of a tall object runs well past the bottom ' +
      'edge, 0.08 when only a rim touches the top). The "prompt" then describes what continues into the new space: the ' +
      'hidden parts of the subject as they would look, in the same view, scale and style, and the background; no sizes, ' +
      'amounts or directions to extend (the canvas is given to the model separately). 30-90 words.\n' +
      'Third exception: when the artist asks for a VECTOR (a vector icon, logo or version of it, an SVG, vectorize, trace ' +
      'it into shapes), they want real editable vector shapes, not a picture that looks flat: never do that as an edit. ' +
      'Answer with action "vector" and in "vector" say which: "icon" when they ask for an icon, logo, symbol or a simplified ' +
      'vector of the subject (an SVG is drawn from it); "trace" when they want this picture itself as vectors, as it is ' +
      '(vectorize, trace, convert to vector). For "icon", the "prompt" describes the icon to draw: the subject reduced to ' +
      'its clearest silhouette and a few shapes, its key colours as hex values, the style they asked for; 30-90 words. For ' +
      '"trace" leave "prompt" empty. "title" is a 2-4 word name for it.\n' +
      `Aspect ratio: supported aspect ratios are ${ASPECTS.join(', ')}. You may freely set "aspect" to any of those whenever ` +
      'the artist asks to change the aspect ratio, frame shape or orientation (portrait, landscape, vertical, horizontal, ' +
      'widescreen, mobile, square, taller, wider, "a different aspect"…) OR whenever the edit, extraction or vector icon ' +
      'you are planning needs a different frame shape to fit the subject well (for example, a full-length dress or standing ' +
      'character fits "2:3" or "3:4" portrait far better than "1:1"; a wide weapon, bench or landscape fits "3:2" or "16:9"). ' +
      `When the artist asks for "a different aspect" without naming one, pick a clearly different aspect ratio from "${curAspect}" ` +
      'that suits the subject best (e.g. "2:3" or "3:4" portrait for a dress or character when currently square or landscape, or ' +
      '"1:1" / "4:3" when currently portrait) and write "prompt" so the whole subject is composed cleanly for that frame. ' +
      `Leave "aspect" empty when "${curAspect}" still fits (and for "texture" and "extend").\n` +
      'Return ONLY JSON: {"action": "edit", "texture", "extract", "extend", "vector" or "answer","title": "texture, extract and vector only: 2-4 word name, e.g. Mossy Cobblestone", ' +
      '"vector": "icon" or "trace" (vector only), ' +
      `"aspect": optional (${ASPECTS.map((a) => `"${a}"`).join('|')}), ` +
      '"extend": {"left": 0, "right": 0, "top": 0, "bottom": 0} (extend only), ' +
      '"thinking": "2-4 short sentences to the artist: what you see and what you will do", ' +
      '"prompt": "the instruction for the image model", "check": "one sentence: how to tell the result did what was asked"}',
    [await visionImage(srcFile), ...(await Promise.all(refFiles.map((f) => visionImage(f))))],
  )
  if (data.action === 'answer') return { action: 'answer' as const, extend: null, aspect: undefined as Aspect | undefined, title: '', thinking: String(data.thinking ?? '').trim(), prompt: '', check: '' }
  if (data.action === 'vector') {
    const trace = data.vector === 'trace' || !data.prompt?.trim()
    return {
      action: 'vector' as const, vector: trace ? ('trace' as const) : ('icon' as const), extend: null, aspect: optAspect(data.aspect) ?? e.aspect, title: String(data.title ?? '').trim().slice(0, 40),
      thinking: String(data.thinking ?? '').trim(), prompt: String(data.prompt ?? '').trim(), check: '',
    }
  }
  if (!data.prompt?.trim()) throw new Error('The agent wrote no instruction')
  const extend = data.action === 'extend' ? readPad(data.extend) : null
  return {
    action: data.action === 'texture' ? ('texture' as const) : data.action === 'extract' ? ('extract' as const) : extend ? ('extend' as const) : ('edit' as const), extend,
    aspect: optAspect(data.aspect) ?? e.aspect,
    title: String(data.title ?? '').trim().slice(0, 40),
    thinking: String(data.thinking ?? '').trim(), prompt: String(data.prompt).trim(), check: String(data.check ?? '').trim(),
  }
}

/** The picture with the brushed area outlined, so the agent sees what will be repainted (vision size). The line runs
 *  just outside the area and nothing inside it is touched, so the agent reads its colours as they are. */
async function maskedView(srcFile: string, maskFile: string) {
  const pic = await sharp(srcFile).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = pic.info
  const mask = sharp(maskFile).resize(w, h, { fit: 'fill' }).ensureAlpha().extractChannel(3)
  const [inside, grown] = await Promise.all([mask.clone().raw().toBuffer(), mask.clone().blur(Math.max(2, Math.round(Math.max(w, h) * 0.004))).raw().toBuffer()])
  const line = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    if (inside[i] >= 128 || grown[i] < 12) continue
    // Magenta, opaque: a ring around the area (a colour game art rarely has, unlike foliage green).
    line[i * 4] = 255
    line[i * 4 + 2] = 255
    line[i * 4 + 3] = 255
  }
  return { data: await sharp(pic.data).composite([{ input: line, raw: { width: w, height: h, channels: 4 } }]).png().toBuffer() }
}

/** Agent edit of a brushed area, step 1: the model repaints the whole area from scratch, so the instruction describes
 *  the finished area (what stays in it too), not a change to it. */
async function agentPlanMasked(p: Project, e: EditPayload, srcFile: string, refFiles: string[], masked: { data: Buffer }) {
  const { data } = await askJson<AgentPlan>(
    'You are a senior game artist driving an image-editing model for a colleague. Image 1 is the image to edit; image 2 ' +
      'is the same image with a magenta line drawn just outside the area the artist brushed (the line is not part of the ' +
      'picture; take every colour from image 1)' +
      (refFiles.length ? '; the other images are references the request names' : '') +
      `. ${agentContext(p, e.stack)}\n` +
      svgNotes(p, [e.source, ...(e.refImages ?? [])]) +
      `The artist asked, about the brushed area: "${e.text}"\n` +
      'Only the brushed area is repainted; everything outside it stays exactly as it is. The model repaints the WHOLE ' +
      'brushed area from scratch: whatever is in it now is gone unless your instruction describes it again. So look ' +
      'closely at what the area holds now and what is around it, work out what the artist wants the area to end up as, ' +
      'and write the instruction as a description of the finished area: every object that should be there afterwards, ' +
      'including the ones that stay (e.g. "keep only one pot" means: draw one pot, the others gone), where each sits, its ' +
      'shape, material, colour and light, and how the area meets what is around it (floor, shadows, parts cut by the ' +
      'edge of the brushing). Match the picture\'s art style, lighting, perspective, scale and level of detail. A reference ' +
      'gives an object\'s look only: draw it in the pose, angle, tilt and size of what it replaces (or what the scene\'s ' +
      'camera would show there), not the reference\'s view of it. Say the viewing angle against the props next to the ' +
      'area too ("seen from as high above as the tyres beside it, its top as open as theirs"). Say sizes and places against things in the picture ' +
      '("as wide as the tyre below it"), never in pixels. If the ' +
      'request is vague, make the choice a good artist would. Do not mention the line, a mask or brushing. 40-130 words.\n' +
      'If they ask a question or want words (a review, ideas, advice) instead of a change, answer with action "answer" and ' +
      'leave "prompt" and "check" empty.\n' +
      'Return ONLY JSON: {"action": "edit" or "answer", "thinking": "2-4 short sentences to the artist: what you see and ' +
      'what you will do", "prompt": "the instruction for the image model", "check": "one sentence: how to tell the ' +
      'brushed area came out as asked"}',
    [await visionImage(srcFile), masked, ...(await Promise.all(refFiles.map((f) => visionImage(f))))],
  )
  const thinking = String(data.thinking ?? '').trim()
  if (data.action === 'answer') return { action: 'answer' as const, extend: null, aspect: undefined as Aspect | undefined, title: '', thinking, prompt: '', check: '' }
  if (!data.prompt?.trim()) throw new Error('The agent wrote no instruction')
  return { action: 'edit' as const, extend: null, aspect: undefined as Aspect | undefined, title: '', thinking, prompt: String(data.prompt).trim(), check: String(data.check ?? '').trim() }
}

/** Agent edit: at most this many tries before it keeps the last one and says what is still off. */
const AGENT_TRIES = 5

/** Agent edit, step 2: compare before and after; when the edit missed, a corrected instruction for the next try.
 *  `misses` are the earlier tries' problems and instructions, so the next instruction does not repeat them. */
async function agentCheck(e: EditPayload, plan: { check: string }, before: string, after: Buffer, misses: { issue: string; prompt: string }[], mode: 'edit' | 'extend' = 'edit', masked?: { data: Buffer } | null, srcAspect?: Aspect, targetAspect?: Aspect) {
  const earlier = misses.length
    ? '\nEarlier tries also missed. Do not write the same instruction again; be more explicit and change the approach ' +
      '(spell out framing, sizes and positions, what must be fully visible, what to remove). Earlier tries:\n' +
      misses.map((m, i) => `${i + 1}. Instruction: "${m.prompt}" -> Problem: ${m.issue}`).join('\n')
    : ''
  const ask =
    mode === 'extend'
      ? 'Image 1 is the original picture; image 2 was made by adding canvas around it and painting the new space ' +
        '(outpainting), so image 2 is larger and image 1 sits inside it unchanged. ' +
        `The artist asked: "${e.text}". ${plan.check ? `Success looks like: ${plan.check}` : ''}\n` +
        'Look at every edge of image 2: is any part of the subject still cut off by the frame? Also fail it when the new ' +
        'parts do not continue the subject naturally (wrong shape, scale or style, a visible seam or step where old meets ' +
        'new, repeated or doubled parts). Small imperfections are fine.\n' +
        'Return ONLY JSON: {"ok": true|false, "issue": "what is wrong, specific and short (empty when ok)", "extend": ' +
        '{"left": 0, "right": 0, "top": 0, "bottom": 0} (when the subject is still cut off: how much more canvas to add ' +
        'on those edges, as a fraction of image 2\'s width or height, enough for the rest of it plus a small margin; 0 ' +
        'elsewhere)}'
      : masked
      ? 'Image 1 is an image before an edit, image 2 is the result, image 3 is image 1 with a magenta line just outside ' +
        `the repainted area (only that area could change; the line is not part of the picture). The artist asked, about that area: "${e.text}". ${plan.check ? `Success looks like: ${plan.check}` : ''}\n` +
        'Judge the repainted area in image 2 against the request literally: is everything that should be there drawn, ' +
        'whole and in the picture\'s style, and is nothing left that should be gone (also faint leftovers or ghosts at the ' +
        'edges of the area)? Fail it too when the area does not blend in (seams, wrong lighting, perspective or scale). ' +
        'Compare each new object with the props next to it: it must look seen by the same camera (as much of its top and ' +
        'sides showing as theirs, verticals tilted the same way, a contact shadow falling the same way); a front or ' +
        'three-quarter view in a scene seen from high above, or the reverse, is a miss. ' +
        'Small imperfections are fine; fail it only for a real miss.' +
        earlier +
        '\nReturn ONLY JSON: {"ok": true|false, "issue": "what is wrong, specific and short (empty when ok)", "placement": ' +
        'true when the miss is mainly an object\'s size, position, angle, tilt or viewing angle, "prompt": "when not ok: a corrected, ' +
        'complete description of the finished area for the editing model, which repaints the whole area from scratch ' +
        '(40-130 words; sizes and places against things in the picture, never in pixels)"}'
      : 'Image 1 is an image before an edit, image 2 is the result. ' +
        `${e.kind === 'marks' && e.marks ? `The artist drew marks/notes on the image (removed in image 1)${e.text ? ` and asked: "${e.text}"` : ''}.` : `The artist asked: "${e.text}".`} ${plan.check ? `Success looks like: ${plan.check}` : ''}\n` +
        (targetAspect && targetAspect !== srcAspect
          ? `Target aspect ratio: ${targetAspect} (changed from ${srcAspect ?? 'the original'}). Image 2 must be composed for a ${targetAspect} frame with the whole subject fitting naturally inside it (not cut off, squashed or stretched).\n`
          : '') +
        'Look at image 2 closely and judge it against the request literally: e.g. "show the whole thing" fails when any ' +
        'part is still cut off by the frame. Did the result do what was asked, without changing what should have stayed, ' +
        'and without artifacts, broken anatomy or style drift? Fail it too when the subject was squashed, stretched or ' +
        'shrunk to fit (its proportions differ from image 1) unless that was asked.' +
        (e.kind === 'marks' && e.marks ? ' Fail it too if any of the drawn marks or notes appear in image 2.' : '') +
        ' Small imperfections are fine; fail it ' +
        'only for a real miss.' +
        earlier +
        `\nReturn ONLY JSON: {"ok": true|false, "issue": "what is wrong, specific and short (empty when ok)", "aspect": "optional (${ASPECTS.join('|')}) only if a retry needs a different aspect ratio to fit the subject", "prompt": ` +
        '"when not ok: a corrected, complete instruction for the editing model, applied to image 1 again (40-130 words)"}'
  const images = [await visionImage(before), await visionImage(after), ...(masked && mode === 'edit' ? [masked] : [])]
  const { data } = await askJson<{ ok?: boolean; issue?: string; prompt?: string; extend?: unknown; placement?: boolean; aspect?: string }>(ask, images)
  return { ok: data.ok !== false, issue: String(data.issue ?? '').trim(), prompt: String(data.prompt ?? '').trim(), extend: readPad(data.extend), placement: data.placement === true, aspect: optAspect(data.aspect) }
}

/** One edit from its payload to the finished picture, not saved. `render` draws it again from another instruction
 *  (the agent's retries). */
async function produce(p: Project, e: EditPayload, text: string, status: (s: string) => void, label: string, aspect?: Aspect) {
  const src = p.image(e.source)!
  const settings = getSettings()
  const styles = getPresets(e.styles)
  const srcFile = p.imagePath(src)
  // A brushed edit (inpaint, vector repaint) asks for a clear result only where the brushed part is clear: a clear
  // result over a solid part is pasted in as holes (a drawing's poster often has a thin clear edge, a sprite's
  // brushing can sit wholly on the sprite).
  const brushed = e.mask && (e.vector || e.kind === 'inpaint')
  const transparent = e.kind === 'remove_bg' || (brushed ? await clearUnder(srcFile, p.imagePath(e.mask!)) : await isTransparent(srcFile))
  const refFiles = (e.refImages ?? []).map((id) => p.imagePath(id)).filter(Boolean)
  const attached = refFiles.length
    ? `Attached images: image 1 is the image to edit${e.attachOriginal ? ', image 2 is the original reference' : ''}; the others are references named in the instructions.`
    : e.attachOriginal
      ? 'Attached images: image 1 is the image to edit, image 2 is the original reference.'
      : ''
  const base = e.padded ? p.imagePath(e.padded) : e.marks ? p.imagePath(e.marks) : srcFile
  const baseMeta = await sharp(base).metadata()
  const W = baseMeta.width!, H = baseMeta.height!
  const maskFile = e.mask ? p.imagePath(e.mask) : ''
  const model = roleRef(maskFile ? 'imageEdit' : 'image', e.model)
  const zoom = e.kind === 'inpaint' && maskFile && !e.vector ? await zoomRegions(maskFile, W, H) : null
  // What the model gets per render: each zoomed part, scaled up so its long side is about the model's 1024 px, or the
  // whole picture. Two pipelines: sharp keeps only one resize in each.
  const inputs = zoom
    ? await Promise.all(zoom.map(async (z) => {
        const k = 1024 / Math.max(z.width, z.height), IW = Math.round(z.width * k), IH = Math.round(z.height * k)
        const zoomed = async (f: string) =>
          sharp(await sharp(f).resize(W, H, { fit: 'fill' }).ensureAlpha().extract(z).png().toBuffer()).resize(IW, IH, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer()
        console.log(`[edit] inpaint zoomed to ${z.width}x${z.height} at ${z.left},${z.top} (x${k.toFixed(2)})`)
        return { IW, IH, image: await zoomed(base) as string | Buffer, mask: await zoomed(maskFile) as string | Buffer, context: [{ data: await zoomContext(base, W, H, z) }] }
      }))
    : [{ IW: W, IH: H, image: base as string | Buffer, mask: maskFile as string | Buffer, context: [] as { data: Buffer }[] }]
  // A zoomed part: the whole picture comes last (after the references, so their numbers in the instructions hold), for
  // the camera; one spot of several: the instructions may be about all of them.
  const spot = zoom
    ? 'Image 1 is a zoomed-in part of a bigger picture; the last attached image is that whole picture, with the part ' +
      'outlined in magenta (the outline is not part of the picture). Draw what you add as seen by the same camera as the ' +
      'props around it in the whole picture: the same viewing angle (as much of its top and sides showing as theirs), ' +
      'perspective, scale, light direction and shadows. Take nothing else from the last image.' +
      (inputs.length > 1 ? ` The part is one of ${inputs.length} brushed spots; the instructions may describe changes at the other spots too: draw here only what belongs at this spot.` : '')
    : ''

  const render = async (text: string, nextAspect?: Aspect) => {
    const curAspect = nextAspect ?? aspect ?? e.aspect
    const reframe = !maskFile && e.kind !== 'extend' && e.kind !== 'seamless' && !!curAspect && Math.abs(W / H - aspectRatio(curAspect)) >= 0.03
    const template = e.kind === 'extend' && transparent ? EXTEND_ISOLATED : e.kind === 'remove_bg' || e.kind === 'seamless' || e.kind === 'restyle' ? systemPrompt(e.kind) : TEMPLATES[e.kind]
    const resolved = assemblePrompt({ template: [template, e.area, spot, attached].filter(Boolean).join(' '), text, styles, aspect: reframe ? curAspect : undefined, transparent: e.kind === 'remove_bg' })
    const color = await colorReference(p, e)
    // One render per spot, side by side.
    const outs = await Promise.all(inputs.map(async ({ IW, IH, image, mask, context }) => {
      if (reframe) {
        const r = aspectRatio(curAspect!)
        const out = await generateImage({
          prompt: resolved, images: [{ data: await sharp(image).png().toBuffer() }, ...color, ...refFiles, ...context],
          model, quality: e.quality || settings.quality, transparent, size: sizeForRatio(r),
        })
        return { out, answer: await fitAspect(out.png, r, transparent ? 'pad' : 'crop') }
      }
      const sq = await toSquare(image, IW, IH)
      const out = await generateImage({
        prompt: resolved, images: [{ data: sq.buf }, ...color, ...refFiles, ...context], mask: maskFile ? { data: await apiMask(mask, IW, IH, sq.side, sq.box) } : undefined,
        model, quality: e.quality || settings.quality, transparent, size: '1024x1024',
      })
      return { out, answer: await fromSquare(out.png, sq.side, sq.box) }
    }))
    const out = outs[0].out
    let answer = outs[0].answer
    // Masked edits keep most of the picture: line the model's redrawn copy up with it first, or the seam shows edges twice.
    const blendBase = e.padded ? p.imagePath(e.padded) : srcFile
    if (zoom) answer = await unzoom(blendBase, outs.map((o) => o.answer), maskFile, W, H, zoom)
    else if (maskFile) answer = await alignAnswer(blendBase, answer, maskFile, W, H)
    let png: Buffer
    let cut: Buffer | undefined
    // Extend, redrawn: the model's whole picture (lined up), nothing stitched.
    if (maskFile && e.kind === 'extend' && e.redraw) png = await sharp(answer).ensureAlpha().png().toBuffer()
    // Extend: switch from the original to the new picture along the line where they agree most, feathered a little.
    else if (maskFile && e.kind === 'extend' && e.box && e.sides) {
      cut = await seamCutMask(blendBase, answer, W, H, e.box, e.sides)
      png = await blendThroughMask(blendBase, answer, cut, W, H, 0.002)
    }
    // A vector repaint is traced: a soft edge would trace as a ring of in-between colours, so it is pasted nearly hard.
    else if (maskFile) png = await blendThroughMask(blendBase, answer, maskFile, W, H, e.kind === 'seamless' ? 0.02 : e.vector ? 0.002 : 0.012, !!e.vector)
    // Colour / style / light passes keep the shape: on an isolated subject, reuse the original's transparency so no
    // haze or backdrop can creep in around it.
    else if (transparent && !reframe && (e.kind === 'restyle' || e.keepOutline)) png = await keepSilhouette(answer, srcFile, W, H)
    else png = answer
    if (e.plainBg && maskFile) png = await snapBackground(png, maskFile, W, H, e.plainBg)
    if (e.kind === 'extend' && transparent && e.box) png = await clearHaze(png, W, H, e.box)
    if (e.cropTo) png = await sharp(png).extract(e.cropTo).png().toBuffer()
    return { png, out, resolved, cut, aspect: curAspect }
  }

status(label)
let r = await render(text)
  let repaired = false
  if (r.cut && !r.out.approximate?.includes('mask')) {
    // Second pass: the model redraws only a band along the join, on the stitched picture, so outlines that did not
    // line up (the model's continuation and the original disagree a little) run through it.
    status(/^Try /.test(label) ? `${label.split(' · ')[0]} · Repairing the join…` : 'Repairing the join…')
    try {
      const band = await joinBand(r.cut, r.png, W, H)
      const sq = await toSquare(r.png, W, H)
      const out = await generateImage({
        prompt: assemblePrompt({ template: REPAIR_JOIN, text: '', styles }), images: [{ data: sq.buf }],
        mask: { data: await apiMask(band, W, H, sq.side, sq.box) }, model, quality: e.quality || settings.quality, transparent, size: '1024x1024',
      })
      const fixed = await alignAnswer(r.png, await fromSquare(out.png, sq.side, sq.box), band, W, H)
      let png = await blendThroughMask(r.png, fixed, band, W, H, 0.008)
      if (e.plainBg) png = await snapBackground(png, band, W, H, e.plainBg)
      if (transparent && e.box) png = await clearHaze(png, W, H, e.box)
      r = { ...r, png }
      repaired = true
    } catch (err) {
      console.log(`[edit] join repair skipped: ${(err as Error).message}`)
    }
  }
  return { r, render, model, transparent, repaired, zoom }
}

queue.register<EditPayload>('edit', {
  async run(p, e) {
    const src = p.image(e.source)
    if (!src || !p.stack(e.stack)) return
    const settings = getSettings()
    const srcFile = p.imagePath(src)
    const refFiles = (e.refImages ?? []).map((id) => p.imagePath(id)).filter(Boolean)
    const status = (s: string) => {
      p.updateStack(e.stack, { status: s })
      p.touch()
    }
    // Agent: the vision model reads the image and the short request, and writes the instruction itself.
    const masked = e.agent && e.kind === 'inpaint' && e.mask ? await maskedView(srcFile, p.imagePath(e.mask)) : null
    const planFile = e.kind === 'marks' && e.marks ? p.imagePath(e.marks) : srcFile
    const plan = e.agent ? (status('Thinking…'), masked ? await agentPlanMasked(p, e, srcFile, refFiles, masked) : await agentPlan(p, e, planFile, refFiles)) : null
    if (plan?.action === 'texture') {
      // A texture from a surface in the picture: a new card beside it (seamless), and this card stays as it is.
      p.updateStack(e.stack, { busy: false, status: '', error: '' })
      const name = plan.title || 'Texture'
      const n = p.insertStack(`${e.stack}_texture`, { kind: 'image', label: name, description: plan.thinking, busy: true, status: 'Queued', origin: e.stack })
      placeBeside(p, e.stack, [{ id: n.id, ...cardSize(1024, 1024) }])
      p.touch()
      const payload: GenPayload = {
        stack: n.id, text: plan.prompt, template: SEAMLESS_TEXTURE, refs: [src.id, ...(e.refImages ?? [])], aspect: '1:1', quality: e.quality || settings.quality,
        model: e.model, transparent: false, op: 'generate', seamless: true, styles: e.styles, display: e.display ?? e.text, input: e.input,
      }
      queue.enqueue(p, 'Texture', `${name} ready`, [{ type: 'generate', payload }])
      return
    }
    // Agent, asked to extract an element: a new image card beside it (on transparency), and this card stays as it is.
    if (plan?.action === 'extract') {
      p.updateStack(e.stack, { busy: false, status: '', error: '' })
      const name = plan.title || 'Extract'
      const aspect = plan.aspect ?? e.aspect ?? '1:1'
      const r = aspectRatio(aspect)
      const n = p.insertStack(`${e.stack}_extract`, { kind: 'image', label: name, description: plan.thinking, busy: true, status: 'Queued', origin: e.stack })
      placeBeside(p, e.stack, [{ id: n.id, ...cardSize(r >= 1 ? 1024 : 1024 * r, r >= 1 ? 1024 / r : 1024) }])
      p.touch()
      const payload: GenPayload = {
        stack: n.id, text: plan.prompt, refs: [src.id, ...(e.refImages ?? [])], aspect, quality: e.quality || settings.quality,
        model: e.model, transparent: true, op: 'generate', styles: e.styles, display: e.display ?? e.text, input: e.input,
      }
      queue.enqueue(p, 'Extract', `${name} ready`, [{ type: 'generate', payload }])
      return
    }
    // Agent, asked for a vector: a new vector card beside it (real shapes, not a flat-looking picture), and this card
    // stays as it is. An icon is drawn as SVG by the chat model from the picture; a trace redraws it flat and traces it.
    if (plan?.action === 'vector') {
      p.updateStack(e.stack, { busy: false, status: '', error: '' })
      if (plan.vector === 'trace') {
        runVectorize(p, { stacks: [e.stack], image: src.id, redraw: true, quality: e.quality, model: e.model })
        return
      }
      const name = plan.title || 'Icon'
      const aspect = plan.aspect ?? e.aspect ?? closestAspect(src.w / src.h)
      const r = aspectRatio(aspect)
      const n = p.insertStack(`${e.stack}_vec`, { kind: 'vector', label: name, description: plan.thinking, busy: true, status: 'Queued', origin: e.stack })
      placeBeside(p, e.stack, [{ id: n.id, ...cardSize(r >= 1 ? 512 : 512 * r, r >= 1 ? 512 / r : 512) }])
      p.touch()
      const jobs = vectorJobs([n.id], {
        kind: 'icon', text: plan.prompt, display: e.display ?? e.text, styles: e.styles ?? [], refs: [src.id, ...(e.refImages ?? [])],
        aspect, quality: e.quality || settings.quality, model: e.model, transparent: true,
      })
      queue.enqueue(p, 'Vector icon', `${name} ready`, jobs)
      return
    }
    // Agent, asked for words (a review, ideas, a question): a note beside the card, and this card stays as it is.
    if (plan?.action === 'answer') {
      p.updateStack(e.stack, { busy: false, status: '', error: '' })
      startAnswer(p, { question: e.input || e.text, images: [src.id, ...(e.refImages ?? [])], stacks: [e.stack], anchor: e.stack })
      return
    }
    // Agent, asked to see more than the frame shows: outpaint (the picture keeps its pixels and proportions).
    if (plan?.action === 'extend' && plan.extend) return agentExtend(p, e, { ...plan, extend: plan.extend }, status)
    let curAspect = plan?.aspect ?? e.aspect
    const srcAspect = closestAspect(src.w / src.h)
    const label = plan ? `Try 1/${AGENT_TRIES} · Editing…` : e.kind === 'inpaint' ? 'Inpainting…' : e.kind === 'seamless' ? 'Making seamless…' : 'Editing…'
    const done = await produce(p, e, plan?.prompt ?? e.text, status, label, curAspect)
    const { render, model, transparent, repaired, zoom } = done
    let r = done.r
    let agent: Record<string, unknown> | undefined
    if (plan) {
      // The agent checks its own work and, while it missed, tries again with a corrected instruction (up to
      // AGENT_TRIES). Stop on the card keeps the latest try. Two size or placement misses in a row end it too: rewording
      // does not move an object the model keeps drawing the same way, and every try costs a render.
      const tries: { prompt: string; ok: boolean; issue: string; placement?: boolean }[] = []
      let prompt = plan.prompt
      let stopped = false
      for (let n = 1; ; n++) {
        // The card shows "Try 2/5 · Checking…" and, while fixing, what the last check found on a second line.
        status(`Try ${n}/${AGENT_TRIES} · Checking…`)
        let verdict
        try {
          verdict = await agentCheck(e, plan, srcFile, r.png, tries.filter((t) => !t.ok), 'edit', masked, srcAspect, curAspect)
        } catch (err) {
          if (err instanceof StoppedError || stopRequested()) {
            stopped = true
            break
          }
          verdict = { ok: true, issue: '', prompt: '', placement: false, aspect: undefined } // a broken check does not throw away a finished edit
        }
        const again = !verdict.ok && verdict.placement && tries.at(-1)?.placement === true
        tries.push({ prompt, ok: verdict.ok, issue: verdict.issue, placement: !verdict.ok && verdict.placement })
        if (verdict.ok || !verdict.prompt || n >= AGENT_TRIES || again) break
        if (stopRequested()) {
          stopped = true
          break
        }
        prompt = verdict.prompt
        if (verdict.aspect) curAspect = verdict.aspect
        status(`Try ${n + 1}/${AGENT_TRIES} · Fixing…\n${verdict.issue}`)
        try {
          r = await render(prompt, curAspect)
        } catch (err) {
          if (!(err instanceof StoppedError || stopRequested())) throw err
          stopped = true
          break
        }
      }
      const last = tries.at(-1)
      agent = {
        request: e.text, thinking: plan.thinking, prompt: plan.prompt, check: plan.check, ...(curAspect ? { aspect: curAspect } : {}), ok: last?.ok ?? true, issue: last?.issue ?? '',
        tries, retried: tries.length > 1, final_prompt: prompt, stopped,
      }
    }
    // A vector card's repaint: the picture is kept off the board, as the parent of the patched vector version.
    if (e.vector && e.mask) {
      status('Tracing the painted part…')
      const flat = await p.addImage({
        data: r.png, op: OP[e.kind], stack: null, parents: [src.id, e.mask, ...(e.refImages ?? [])], prompt: e.display ?? e.text, resolved: r.resolved,
        params: { input: e.input, edit: e.kind, image_model: model, quality: e.quality, styles: e.styles, usage: r.out.usage, approximate: r.out.approximate },
      })
      const img = await vectorPatch(p, { stack: e.stack, source: src.id, png: r.png, mask: p.imagePath(e.mask), prompt: e.display ?? e.text, resolved: r.resolved, parents: [flat.id], params: { input: e.input, edit: e.kind } })
      return finish(p, e.stack, img)
    }
    const img = await p.addImage({
      data: r.png, op: OP[e.kind], stack: e.stack, parents: [src.id, ...(e.marks ? [e.marks] : []), ...(e.mask ? [e.mask] : []), ...(e.padded ? [e.padded] : []), ...(e.refImages ?? [])],
      prompt: e.display ?? e.text, resolved: r.resolved,
      params: { input: e.input, edit: e.kind, image_model: model, chat_model: roleRef('text'), quality: e.quality, transparent, styles: e.styles, ...(curAspect ? { aspect: curAspect } : {}), revised_prompt: r.out.revisedPrompt, usage: r.out.usage, approximate: r.out.approximate, agent, ...(e.reprompt ? { reprompt: e.reprompt } : {}), ...(zoom ? { zoom: zoom.length > 1 ? zoom : zoom[0] } : {}), ...(e.kind === 'extend' ? { redraw: !!e.redraw, repaired } : {}) },
    })
    finish(p, e.stack, img)
  },
  fail: (p, e, error) => {
    p.updateStack(e.stack, { busy: false, status: '', error: error === 'Stopped' ? '' : error })
    p.touch()
  },
})

/** Extends past this size are scaled down first (the model draws about 1.5k px; a bigger canvas only adds blur). */
const MAX_CANVAS = 3072

/** Extend's inputs, set on `payload`: the picture on its larger transparent canvas, the mask of the new space, where
 *  the original sits, and the canvas described for the prompt. `ext`: canvas to add per side, as fractions. */
async function prepareExtend(p: Project, src: ImageRow, ext: Pad, payload: EditPayload) {
  const clamp = (v: number) => Math.max(0, Math.min(2, Number(v) || 0))
  let w = src.w, h = src.h
  let pad = { left: Math.round(clamp(ext.left) * w), right: Math.round(clamp(ext.right) * w), top: Math.round(clamp(ext.top) * h), bottom: Math.round(clamp(ext.bottom) * h) }
  if (!pad.left && !pad.right && !pad.top && !pad.bottom) throw new Error('Choose how far to extend')
  const file = p.imagePath(src)
  let pic: string | Buffer = file
  const k = Math.min(1, MAX_CANVAS / Math.max(w + pad.left + pad.right, h + pad.top + pad.bottom))
  if (k < 1) {
    w = Math.round(w * k)
    h = Math.round(h * k)
    pad = { left: Math.round(pad.left * k), right: Math.round(pad.right * k), top: Math.round(pad.top * k), bottom: Math.round(pad.bottom * k) }
    pic = await sharp(file).resize(w, h, { fit: 'fill' }).png().toBuffer()
  }
  const W = w + pad.left + pad.right, H = h + pad.top + pad.bottom
  const padded = await sharp(pic).ensureAlpha().extend({ ...pad, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
  // Mask: white over the new border and a band just inside the original edges (so the seam blends inside
  // the old picture, where the model's version continues it), transparent over the rest of the original.
  const band = Math.round(Math.max(w, h) * 0.03)
  const inset = { l: pad.left ? band : 0, r: pad.right ? band : 0, t: pad.top ? band : 0, b: pad.bottom ? band : 0 }
  const hole = { width: Math.max(1, w - inset.l - inset.r), height: Math.max(1, h - inset.t - inset.b) }
  const mask = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } })
    .composite([{ input: { create: { ...hole, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }, left: pad.left + inset.l, top: pad.top + inset.t, blend: 'dest-out' }])
    .png()
    .toBuffer()
  const sideNames = (['left', 'right', 'top', 'bottom'] as const).filter((k) => pad[k])
  const sides = sideNames.map((k) => `${pad[k]} px on the ${k}`)
  const bg = (await isTransparent(file)) ? null : await plainEdgeColour(file, sideNames)
  if (bg) payload.plainBg = bg
  payload.box = { left: pad.left, top: pad.top, width: w, height: h }
  payload.sides = sideNames
  const hex = bg && `#${bg.map((v) => v.toString(16).padStart(2, '0')).join('')}`
  payload.area =
    `The new canvas is ${W} x ${H} px; the original ${w} x ${h} px picture is placed at ${pad.left}, ${pad.top}. ` +
    `New space to fill: ${sides.join(', ')}.` +
    (hex
      ? ` The picture is on a plain, flat ${hex} background: the new space is that same plain ${hex} background, with no sky, ` +
        'clouds, scenery, floor, horizon, shadow or gradient. Only continue the parts of the subject that the old edges cut ' +
        'off, at the same scale and position.'
      : '')
  payload.padded = (await p.addImage({ data: padded, op: 'crop', parents: [src.id], params: { extend: pad } })).id
  payload.mask = (await p.addImage({ data: mask, op: 'mask', parents: [src.id] })).id
}

/** Agent, asked to see more than the frame shows: extend the canvas where the subject is cut off, check, and while it
 *  is still cut off, extend the latest result further on those edges (a miss of another kind is drawn again). */
async function agentExtend(p: Project, e: EditPayload, plan: { thinking: string; prompt: string; check: string; extend: Pad }, status: (s: string) => void) {
  const src = p.image(e.source)!
  const srcFile = p.imagePath(src)
  let cur = src // the picture the next try grows
  let pad = plan.extend
  let prompt = plan.prompt
  let last: Awaited<ReturnType<typeof produce>> | null = null
  const tries: { prompt: string; ok: boolean; issue: string }[] = []
  let stopped = false
  let note = '' // what the last check found, shown under the step
  for (let n = 1; ; n++) {
    const x: EditPayload = { stack: e.stack, kind: 'extend', source: cur.id, text: prompt, styles: e.styles, quality: e.quality, model: e.model }
    await prepareExtend(p, cur, pad, x)
    try {
      last = await produce(p, x, prompt, status, `Try ${n}/${AGENT_TRIES} · Extending ${padText(pad)}…${note && `\n${note}`}`)
    } catch (err) {
      if (!(err instanceof StoppedError || stopRequested()) || !last) throw err
      stopped = true
      break
    }
    status(`Try ${n}/${AGENT_TRIES} · Checking…`)
    let verdict
    try {
      verdict = await agentCheck(e, plan, srcFile, last.r.png, [], 'extend')
    } catch (err) {
      if (err instanceof StoppedError || stopRequested()) {
        stopped = true
        break
      }
      verdict = { ok: true, issue: '', prompt: '', extend: null }
    }
    tries.push({ prompt: `Extend ${padText(pad)}. ${prompt}`, ok: verdict.ok, issue: verdict.issue })
    if (verdict.ok || n >= AGENT_TRIES) break
    if (stopRequested()) {
      stopped = true
      break
    }
    if (verdict.extend) {
      // Still cut off: grow this result further on the edges the check named.
      cur = await p.addImage({ data: last.r.png, op: 'edit', parents: [cur.id], prompt: e.display ?? e.text })
      pad = verdict.extend
      status(`Try ${n + 1}/${AGENT_TRIES} · Extending ${padText(pad)}…\n${verdict.issue}`)
    } else {
      // Another kind of miss (a seam, a wrong continuation): the same extend again, told what went wrong.
      prompt = `${plan.prompt} Avoid this: ${verdict.issue}`
      status(`Try ${n + 1}/${AGENT_TRIES} · Redrawing…\n${verdict.issue}`)
    }
  }
  if (!last) throw new StoppedError()
  const final = tries.at(-1)
  const agent = {
    request: e.text, thinking: plan.thinking, prompt: plan.prompt, check: plan.check, ok: final?.ok ?? true, issue: final?.issue ?? '',
    tries, retried: tries.length > 1, stopped, mode: 'extend',
  }
  const img = await p.addImage({
    data: last.r.png, op: 'edit', stack: e.stack, parents: [src.id, ...(e.refImages ?? [])], prompt: e.display ?? e.text, resolved: last.r.resolved,
    params: { input: e.input, edit: 'extend', image_model: last.model, chat_model: roleRef('text'), quality: e.quality, transparent: last.transparent, styles: e.styles, revised_prompt: last.r.out.revisedPrompt, usage: last.r.out.usage, approximate: last.r.out.approximate, agent, repaired: last.repaired },
  })
  finish(p, e.stack, img)
}

export interface EditRequest {
  stack: string
  kind: EditKind
  text?: string
  styles?: string[]
  aspect?: Aspect
  quality?: string
  model?: string
  /** data URL: the current image with the marks painted on (kind 'marks'). */
  marks?: string
  /** data URL: white where painted, transparent elsewhere, image size (kind 'inpaint'). */
  mask?: string
  /** kind 'extend': border to add, as fractions of the width / height. */
  extend?: { left: number; right: number; top: number; bottom: number }
  /** kind 'edit' | 'marks' | 'inpaint': let the agent look at the image and write the instruction from a short request. */
  agent?: boolean
  /** kind 'extend': redraw the whole picture instead of keeping the original's pixels (see EditPayload.redraw). */
  redraw?: boolean
  /** A slide card: the slide the edit is aimed at (the one on show), none for the whole deck. */
  page?: string
}

const decode = (s: string) => Buffer.from(String(s).split(',', 2).at(-1) ?? '', 'base64')

/** Run an edit on a card. A text with an answer or properties preset in it runs that instead (presetRun.ts). Returns
 *  the card to wait for: the edited card, or the chat an answer goes in. */
export async function runEdit(p: Project, r: EditRequest): Promise<{ wait: string }> {
  const s = p.stack(r.stack)
  if (!s?.active_image) throw new Error('This card has no image to edit')
  if (s.busy) throw new Error('This card is busy')
  // A video's or a model's picture is only its poster: edit a frame or a render taken from it instead.
  if (kindSpec(s.kind).media === 'video') throw new Error('A video card cannot be edited as a picture: Extract frame makes an image card to edit')
  if (kindSpec(s.kind).media === 'model') throw new Error('A 3D model card cannot be edited as a picture: Render makes an image card to edit')
  // A slide card is changed by the agent rewriting its spec (slides.ts), never as a picture.
  if (kindSpec(s.kind).media === 'slides') {
    if (r.kind !== 'edit') throw new Error('A slide card takes text edits only')
    return runSlidesEdit(p, s.id, r.text ?? '', r.page)
  }
  const src = p.image(s.active_image)!
  const text = (r.text ?? '').trim()
  const mode = r.kind === 'edit' ? modeOf(text) : 'edit'
  if (mode === 'answer') {
    const refs = await resolveRefs(p, text, 2)
    return { wait: runAnswer(p, s.id, refs.model, refs.images) }
  }
  if (mode === 'properties') {
    runProperties(p, s.id, expandPresets(text, 'model'))
    return { wait: s.id }
  }
  if ((r.kind === 'edit' || r.kind === 'inpaint') && !text) throw new Error('Say what to change')
  if (r.kind === 'restyle' && !r.styles?.length) throw new Error('Turn on a style to restyle in')
  // Prompt presets may attach the original and keep the outline; pasted cards become references after those.
  const flags = presetFlags(text)
  if (flags.attachOriginal && !s.data.box && p.stackImages(s.id).length < 2) throw new Error('Nothing to match yet: this card has only its original version')
  const refs = await resolveRefs(p, text, flags.attachOriginal ? 3 : 2)
  const payload: EditPayload = {
    stack: s.id, kind: r.kind, source: src.id, text: withNoteText(p, s.id, refs.model, text), display: refs.display, input: text, refImages: refs.images, ...flags,
    redraw: r.kind === 'extend' && !!r.redraw, aspect: optAspect(r.aspect),
    styles: r.styles ?? [], quality: r.quality || getSettings().quality, model: r.model,
  }
  // A vector card stays vector: its edit is a new vector version (vectorAI.ts), not a picture. Repaint is the brushed
  // edit, then only the painted part's shapes are replaced (vectorPatch).
  const vector = kindSpec(s.kind).media === 'vector'
  payload.agent = !!r.agent && (r.kind === 'edit' || r.kind === 'marks' || (r.kind === 'inpaint' && !vector))
  if (vector && r.kind === 'inpaint') {
    payload.vector = true
    payload.text = `${payload.text}\n${REPAINT_FLAT}`
  } else if (vector) {
    if (r.kind !== 'edit') throw new Error('A vector card takes text edits and Repaint only')
    const v: VectorEditPayload = {
      stack: s.id, source: src.id, text: payload.text, display: payload.display ?? text, input: text, refs: payload.refImages ?? [],
      styles: payload.styles ?? [], quality: payload.quality, model: r.model,
    }
    p.updateStack(s.id, { busy: true, error: '', status: 'Queued' })
    p.touch()
    queue.enqueue(p, 'Vector edit', 'Vector edit ready', [{ type: 'vector_edit', payload: v }])
    return { wait: s.id }
  }
  if (r.kind === 'marks') {
    if (!r.marks) throw new Error('No marks on this card')
    payload.marks = (await p.addImage({ data: decode(r.marks), op: 'annotate', parents: [src.id], prompt: text })).id
  }
  if (r.kind === 'inpaint') {
    if (!r.mask) throw new Error('Paint the area to change first')
    payload.mask = (await p.addImage({ data: decode(r.mask), op: 'mask', parents: [src.id] })).id
  }
  if (r.kind === 'extend') await prepareExtend(p, src, r.extend ?? { left: 0.25, right: 0.25, top: 0, bottom: 0 }, payload)
  if (r.kind === 'seamless') {
    // Shift by half a tile (wrapping round), so the old tile edges meet in a cross through the middle and the new edges
    // are pixels that were next to each other inside the picture; then only that cross is repainted. The result tiles.
    const file = p.imagePath(src)
    const W = src.w, H = src.h
    const hw = Math.floor(W / 2), hh = Math.floor(H / 2)
    const part = (left: number, top: number, width: number, height: number) => sharp(file).extract({ left, top, width, height }).png().toBuffer()
    const rolled = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([
        { input: await part(hw, hh, W - hw, H - hh), left: 0, top: 0 },
        { input: await part(0, hh, hw, H - hh), left: W - hw, top: 0 },
        { input: await part(hw, 0, W - hw, hh), left: 0, top: H - hh },
        { input: await part(0, 0, hw, hh), left: W - hw, top: H - hh },
      ])
      .png()
      .toBuffer()
    // More of the texture all round (it repeats, so the margin is the other side of the tile).
    const m = Math.round(Math.max(W, H) * 0.125)
    const tiled = await sharp({ create: { width: W * 3, height: H * 3, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([0, 1, 2].flatMap((y) => [0, 1, 2].map((x) => ({ input: rolled, left: x * W, top: y * H }))))
      .png()
      .toBuffer()
    const wrapped = await sharp(tiled).extract({ left: W - m, top: H - m, width: W + 2 * m, height: H + 2 * m }).png().toBuffer()
    const band = Math.max(6, Math.round(Math.max(W, H) * 0.04)) // half-width of the repainted cross
    const sx = m + W - hw, sy = m + H - hh
    const EW = W + 2 * m, EH = H + 2 * m
    const mask = await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${EW}" height="${EH}"><rect x="${sx - band}" y="0" width="${band * 2}" height="${EH}" fill="#fff"/>` +
          `<rect x="0" y="${sy - band}" width="${EW}" height="${band * 2}" fill="#fff"/></svg>`,
      ),
    )
      .png()
      .toBuffer()
    payload.padded = (await p.addImage({ data: wrapped, op: 'crop', parents: [src.id], params: { roll: { x: hw, y: hh }, margin: m } })).id
    payload.mask = (await p.addImage({ data: mask, op: 'mask', parents: [src.id] })).id
    payload.cropTo = { left: m, top: m, width: W, height: H }
  }
  p.updateStack(s.id, { busy: true, error: '', status: 'Queued' })
  p.touch()
  const title = { edit: 'Edit', marks: 'Edit (marks)', inpaint: 'Inpaint', extend: 'Extend', remove_bg: 'Remove background', seamless: 'Make seamless', restyle: 'Restyle' }[r.kind]
  queue.enqueue(p, title, `${title} ready`, [{ type: 'edit', payload }])
  return { wait: s.id }
}

// ---------------------------------------------------------------------------
// Local operations (instant, no AI)
// ---------------------------------------------------------------------------

export async function upscale(p: Project, stack: string, factor = 2) {
  const s = p.stack(stack)
  if (!s?.active_image) throw new Error('No image')
  const src = p.image(s.active_image)!
  const f = Math.max(1.25, Math.min(4, factor))
  const png = await sharp(p.imagePath(src)).resize(Math.round(src.w * f), Math.round(src.h * f), { kernel: 'lanczos3' }).sharpen({ sigma: 0.6 }).png().toBuffer()
  const img = await p.addImage({ data: png, op: 'upscale', stack, parents: [src.id], params: { factor: f, method: 'lanczos3 resample' } })
  finish(p, stack, img)
}

export async function crop(p: Project, stack: string, box: [number, number, number, number]) {
  const s = p.stack(stack)
  if (!s?.active_image) throw new Error('No image')
  const src = p.image(s.active_image)!
  const [x0, y0, x1, y1] = box.map((v) => Math.max(0, Math.min(1, Number(v))))
  const left = Math.round(Math.min(x0, x1) * src.w), top = Math.round(Math.min(y0, y1) * src.h)
  const width = Math.max(8, Math.round(Math.abs(x1 - x0) * src.w)), height = Math.max(8, Math.round(Math.abs(y1 - y0) * src.h))
  const png = await sharp(p.imagePath(src)).extract({ left, top, width: Math.min(width, src.w - left), height: Math.min(height, src.h - top) }).png().toBuffer()
  const img = await p.addImage({ data: png, op: 'crop', stack, parents: [src.id], params: { box } })
  finish(p, stack, img)
}

/** A version becomes the start of a new card next to this one (the file is shared, it never changes). */
export async function branch(p: Project, stack: string, image: string) {
  const s = p.stack(stack)
  const img = p.image(image)
  if (!s || !img || img.stack !== stack) throw new Error('That version is not in this card')
  const n = p.insertStack(`${s.id}_branch`, { kind: s.kind === 'vector' ? 'vector' : 'image', label: s.label ? `${s.label} (branch)` : '', origin: s.id })
  const copy = await p.addImage({ data: Buffer.alloc(0), file: img.file, op: 'branch', stack: n.id, parents: [img.id], prompt: img.prompt, resolved: img.resolved, params: img.params, media: img.media ?? undefined })
  p.updateStack(n.id, { active_image: copy.id })
  // The version's drawing comes along (the new card's window re-parents the records to its own shape).
  const marks = p.marks(img.id)
  if (marks) p.setMarks(copy.id, n.id, { ...marks, stamp: Date.now() })
  placeBeside(p, s.id, [{ id: n.id, ...cardSize(img.w, img.h) }])
  p.touch()
  return n.id
}

/** Generate a version again with the same prompt and settings; the result is a new version of the card. `fix` is added
 *  to the instruction (a recipe's Check, redo the misses: what the last try got wrong). */
export function rerun(p: Project, stack: string, image: string, fix = '') {
  const s = p.stack(stack)
  const img = p.image(image)
  if (!s || !img) throw new Error('No such version')
  if (s.busy) throw new Error('This card is busy')
  const prm = img.params as Record<string, any>
  const text = [img.prompt, fix].filter(Boolean).join('\n')
  if (img.op === 'generate' || img.op === 'variation' || img.op === 'rerender') {
    const payload: GenPayload = {
      stack, text, styles: prm.styles ?? [], refs: img.parents.filter((id) => p.image(id)), aspect: (prm.aspect as Aspect) ?? closestAspect(img.w / img.h),
      quality: prm.quality ?? getSettings().quality, model: prm.image_model, transparent: !!prm.transparent, op: img.op, template: prm.template,
    }
    p.updateStack(stack, { busy: true, error: '', status: 'Queued' })
    p.touch()
    queue.enqueue(p, 'Run again', 'New version ready', [{ type: 'generate', payload }])
    return
  }
  if (img.op === 'edit' || img.op === 'inpaint' || img.op === 'remove_bg') {
    const kind = (prm.edit as EditKind) ?? 'edit'
    if (kind === 'inpaint' || kind === 'extend' || kind === 'marks' || kind === 'seamless') throw new Error('Brush, extend, seamless and marks edits are repeated from their tools')
    p.updateStack(stack, { busy: true, error: '', status: 'Queued' })
    p.touch()
    queue.enqueue(p, 'Run again', 'New version ready', [{
      type: 'edit',
      payload: { stack, kind, source: img.parents[0], text, styles: prm.styles ?? [], aspect: optAspect(prm.aspect), quality: prm.quality ?? getSettings().quality, model: prm.image_model } satisfies EditPayload,
    }])
    return
  }
  throw new Error(`"${img.op}" versions can't be run again here`)
}

export interface RepromptRequest {
  stack: string
  image?: string
  text: string
  /** Extra reference card ids selected in the bar. */
  refs?: string[]
}

interface RepromptPayload {
  stack: string
  image: string
  text: string
  refs: string[]
}

const REPROMPTABLE_OPS = new Set(['generate', 'variation', 'rerender', 'edit', 'inpaint', 'remove_bg'])

/** Follow `branch` parents back to the version that actually generated or edited the picture. */
function unwrapBranch(p: Project, img: ImageRow): ImageRow {
  let cur: ImageRow | null = img
  const seen = new Set<string>()
  while (cur && cur.op === 'branch' && cur.parents[0] && !seen.has(cur.id)) {
    seen.add(cur.id)
    cur = p.image(cur.parents[0])
  }
  return cur ?? img
}

queue.register<RepromptPayload>('reprompt', {
  async run(p, e) {
    const s = p.stack(e.stack)
    const img = p.image(e.image)
    if (!s || !img) return
    const base = unwrapBranch(p, img)
    const prm = (img.params ?? {}) as Record<string, any>
    const settings = getSettings()
    const styleIds: string[] = Array.isArray(prm.styles) ? prm.styles : []
    const styles = getPresets(styleIds)
    const isEdit = base.op === 'edit' || base.op === 'inpaint' || base.op === 'remove_bg'
    const prevPrompt = String(prm.agent?.final_prompt || prm.agent?.prompt || img.prompt || '').trim()

    if (isEdit) {
      const srcId = base.parents[0]
      const src = srcId ? p.image(srcId) : undefined
      if (!src) throw new Error('Original image before this edit is missing')
      const origRefs = base.parents.slice(1).filter((id) => {
        const r = p.image(id)
        return r && r.op !== 'mask' && r.op !== 'annotate' && r.op !== 'crop'
      })
      const pasted = await resolveRefs(p, e.text, 2 + origRefs.length)
      const refImages = [...new Set([...origRefs, ...e.refs.filter((id) => p.image(id)), ...pasted.images])]
      const images = [p.imagePath(src), p.imagePath(img), ...refImages.map((id) => p.imagePath(id))].filter(Boolean)
      const kind = ((prm.edit as EditKind) ?? (base.op === 'inpaint' ? 'inpaint' : base.op === 'remove_bg' ? 'remove_bg' : 'edit'))
      const mask = kind === 'inpaint' ? base.parents.find((id) => p.image(id)?.op === 'mask') : undefined

      const curAspect = optAspect(prm.aspect) ?? closestAspect(src.w / src.h)
      p.updateStack(s.id, { status: 'Rewriting prompt…' })
      p.touch()
      const { data } = await askJson<{ thinking?: string; prompt?: string; aspect?: string }>(
        contextBlock(p) +
          'The artist ran an image edit but is not satisfied with the result. Instead of editing the bad output again, ' +
          'they want to re-run the edit on the ORIGINAL image using a better prompt.\n' +
          'Image 1 is the original image before the edit. Image 2 is the unsatisfactory result from the previous prompt.' +
          (refImages.length ? ` Images 3..${2 + refImages.length} are reference images.` : '') +
          '\n' +
          `Previous prompt: ${prevPrompt || '(none)'}\n` +
          `Current aspect ratio: ${curAspect} (supported: ${ASPECTS.join(', ')}). If the requested changes call for a different aspect ratio or frame shape, also return "aspect" set to the best-fitting one.\n` +
          (prm.input && prm.input !== prevPrompt ? `Original user request: ${prm.input}\n` : '') +
          (styles.length ? `Art styles are applied separately (${styles.map((x) => x.name).join(', ')}), so do not restate style.\n` : '') +
          `Artist's requested changes to the prompt: ${pasted.model}\n\n` +
          'Rewrite the edit instruction for the image model so it fixes what the artist asked for while keeping what worked. ' +
          'Be specific, concrete and visual, 20-80 words, no text or logos unless asked. ' +
          'Return ONLY JSON: {"thinking": "one short sentence on what changed", "prompt": "the new edit instruction", "aspect": "optional aspect ratio"}',
        images,
      )
      if (stopRequested()) return
      const newPrompt = String(data.prompt ?? '').trim()
      if (!newPrompt) throw new Error('The agent wrote no prompt')
      const thinking = String(data.thinking ?? '').trim()
      const nextAspect = optAspect(data.aspect) ?? optAspect(prm.aspect)
      p.updateStack(s.id, { status: 'Queued' })
      p.touch()
      queue.enqueue(p, 'Re-prompt', 'New version ready', [{
        type: 'edit',
        payload: {
          stack: s.id,
          kind: kind === 'restyle' ? 'edit' : kind,
          source: src.id,
          text: newPrompt,
          display: newPrompt,
          styles: styleIds,
          aspect: nextAspect,
          quality: prm.quality ?? settings.quality,
          model: prm.image_model,
          mask,
          refImages,
          agent: false,
          reprompt: { from: img.id, request: pasted.display || e.text, previous: prevPrompt, thinking },
        } satisfies EditPayload,
      }])
      return
    }

    const origRefs = base.parents.filter((id) => p.image(id))
    const pasted = await resolveRefs(p, e.text, origRefs.length + 1)
    const refs = [...new Set([...origRefs, ...e.refs.filter((id) => p.image(id)), ...pasted.images])]
    const images = [p.imagePath(img), ...refs.map((id) => p.imagePath(id))].filter(Boolean)

    const curAspect = optAspect(prm.aspect) ?? closestAspect(img.w / img.h)
    p.updateStack(s.id, { status: 'Rewriting prompt…' })
    p.touch()
    const { data } = await askJson<{ thinking?: string; prompt?: string; aspect?: string }>(
      contextBlock(p) +
        'The artist generated an image but is not satisfied with the result. Instead of editing the output image, ' +
        'they want to re-generate from scratch using an improved prompt.\n' +
        'Image 1 is the unsatisfactory result from the previous prompt.' +
        (refs.length ? ` Images 2..${1 + refs.length} are reference images.` : '') +
        '\n' +
        `Previous prompt: ${prevPrompt || '(none)'}\n` +
        `Current aspect ratio: ${curAspect} (supported: ${ASPECTS.join(', ')}). If the requested changes call for a different aspect ratio or frame shape, also return "aspect" set to the best-fitting one.\n` +
        (prm.input && prm.input !== prevPrompt ? `Original user request: ${prm.input}\n` : '') +
        (styles.length ? `Art styles are applied separately (${styles.map((x) => x.name).join(', ')}), so do not restate style.\n` : '') +
        `Artist's requested changes to the prompt: ${pasted.model}\n\n` +
        'Rewrite the image generation prompt so it incorporates the artist\'s changes while preserving the intent and useful details of the previous prompt. ' +
        'Be concrete and visual, 40-90 words, no text or logos unless asked. ' +
        'Return ONLY JSON: {"thinking": "one short sentence on what changed", "prompt": "the new generation prompt", "aspect": "optional aspect ratio"}',
      images,
    )
    if (stopRequested()) return
    const newPrompt = String(data.prompt ?? '').trim()
    if (!newPrompt) throw new Error('The agent wrote no prompt')
    const thinking = String(data.thinking ?? '').trim()
    const ctxIds = Array.isArray(prm.context)
      ? prm.context.map((c: any) => (typeof c === 'string' ? c : c?.id)).filter((x: unknown): x is string => typeof x === 'string' && !!x)
      : undefined
    const payload: GenPayload = {
      stack: s.id,
      text: newPrompt,
      display: newPrompt,
      styles: styleIds,
      refs,
      aspect: optAspect(data.aspect) ?? curAspect,
      quality: prm.quality ?? settings.quality,
      model: prm.image_model,
      transparent: !!prm.transparent,
      op: (base.op === 'variation' || base.op === 'rerender' ? base.op : 'generate') as ImageOp,
      template: prm.template,
      seamless: prm.template === SEAMLESS_TEXTURE,
      context: ctxIds?.length ? ctxIds : undefined,
      reprompt: { from: img.id, request: pasted.display || e.text, previous: prevPrompt, thinking },
    }
    p.updateStack(s.id, { status: 'Queued' })
    p.touch()
    queue.enqueue(p, 'Re-prompt', 'New version ready', [{ type: 'generate', payload }])
  },
  fail: (p, e, error) => {
    p.updateStack(e.stack, { busy: false, status: '', error: error === 'Stopped' ? '' : error })
    p.touch()
  },
})

/** Rewrite a version's prompt with the agent and run its previous action (generate or edit) again. */
export function runReprompt(p: Project, req: RepromptRequest) {
  const s = p.stack(req.stack)
  const img = p.image(req.image ?? s?.active_image ?? '')
  if (!s || !img) throw new Error('No such version')
  if (s.busy) throw new Error('This card is busy')
  const text = String(req.text ?? '').trim()
  if (!text) throw new Error('Say what should change in the prompt')
  const base = unwrapBranch(p, img)
  if (!REPROMPTABLE_OPS.has(base.op)) throw new Error(`"${base.op}" versions can't be re-prompted`)
  const refs = [...new Set((req.refs ?? []).map((id) => p.stack(id)?.active_image).filter((x): x is string => !!x && x !== img.id))]
  p.updateStack(s.id, { busy: true, error: '', status: 'Queued' })
  p.touch()
  queue.enqueue(p, 'Re-prompt', '', [{ type: 'reprompt', payload: { stack: s.id, image: img.id, text, refs } }], false)
}

