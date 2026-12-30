/** Animation cards (docs/card-system.md §3.4): each version is a sprite sheet (its poster) with a grid in its media
 *  (core animation.ts). Made by importing a GIF (frames packed into a sheet; the GIF kept as the source), by using an
 *  image card's picture as a sheet (Use as sprite sheet: a new card from it), or by the image model drawing a sheet
 *  (Generate with Animation on, Make animation on an image card). AI edits work on the whole sheet and keep the grid
 *  (Project.addImage inherits it); Make frames consistent (frames lined up, no AI) and Edit one frame are edits of their own. Exports: the sheet
 *  with a JSON of frame rects, a GIF, an animated WebP and the frames as PNGs. */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { ASPECTS, aspectRatio, assemblePrompt, animMedia, cleanGrid, DEFAULT_GRID, frameRect, gridOf, type AnimGrid, type Aspect } from '@studio/core'
import { cardSize, placeBeside, placeLoose, versionCardSize } from './layout.ts'
import { getPresets, getSettings } from './library.ts'
import { newId, type ImageRow, type Project, type StackRow } from './project.ts'
import { queue } from './queue.ts'
import { generateImage, roleRef } from './ai/index.ts'
import { fitAspect } from './imaging.ts'
import { zip } from './export.ts'
import { fillKind, isEmpty } from './emptyCard.ts'
import { alignFrames, fitGrid } from './frames.ts'
import { pickContext } from './context.ts'

// -- import -----------------------------------------------------------------------------------------------------------

/** Is this file an animated GIF (more than one frame)? */
export async function isAnimatedGif(data: Buffer) {
  try {
    const m = await sharp(data, { animated: true }).metadata()
    return m.format === 'gif' && (m.pages ?? 1) > 1
  } catch {
    return false
  }
}

/** A GIF's frames packed into a sheet (cols × rows, reading order), its fps from the frame delays. */
async function gifToSheet(data: Buffer) {
  const m = await sharp(data, { animated: true }).metadata()
  const n = m.pages ?? 1
  const w = m.width!
  const h = m.pageHeight ?? m.height!
  const raw = await sharp(data, { animated: true }).ensureAlpha().raw().toBuffer()
  const cols = Math.ceil(Math.sqrt(n))
  const rows = Math.ceil(n / cols)
  const frame = w * h * 4
  const comps = Array.from({ length: n }, (_, i) => ({
    input: raw.subarray(i * frame, (i + 1) * frame), raw: { width: w, height: h, channels: 4 as const }, left: (i % cols) * w, top: Math.floor(i / cols) * h,
  }))
  const sheet = await sharp({ create: { width: cols * w, height: rows * h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(comps).png().toBuffer()
  const delays = (m.delay ?? []).filter((d) => d > 0)
  const avg = delays.length ? delays.reduce((a, b) => a + b, 0) / delays.length : 100
  const grid = cleanGrid({ cols, rows, count: n, fps: Math.round(1000 / Math.max(16, avg)), loop: 'loop' })
  return { sheet, grid }
}

/** A dropped GIF: a new animation card (or an empty card filled), the GIF kept as the version's source. */
export async function importGif(p: Project, f: { data: Buffer; name?: string }, opts: { into?: StackRow; at?: { x: number; y: number } } = {}) {
  const { sheet, grid } = await gifToSheet(f.data)
  const source = `images/${newId()}.gif`
  fs.writeFileSync(path.join(p.folder, source), f.data)
  const name = f.name?.replace(/\.[^.]+$/, '') || 'animation'
  const into = isEmpty(opts.into) ? opts.into : null
  const s = into ?? p.insertStack(name, { kind: 'animation', label: name })
  const img = await p.addImage({ data: sheet, op: 'import', stack: s.id, params: { name: f.name }, media: animMedia(grid, source) })
  const size = versionCardSize(img)
  if (into) {
    fillKind(p, into, 'animation')
    const cx = (into.x ?? 0) + (into.w ?? size.w) / 2
    const cy = (into.y ?? 0) + (into.h ?? size.h) / 2
    p.updateStack(s.id, { active_image: img.id, ...size, x: Math.round(cx - size.w / 2), y: Math.round(cy - size.h / 2), ...(into.label && into.label !== 'Card' ? {} : { label: name }) })
  } else {
    p.updateStack(s.id, { active_image: img.id })
    placeLoose(p, [{ id: s.id, ...size }], opts.at && { x: opts.at.x - size.w / 2, y: opts.at.y - size.h / 2 })
  }
  return s.id
}

// -- the grid -----------------------------------------------------------------------------------------------------------

/** Guess the grid of a sheet (frames.ts fitGrid): the cells, and the margins and gaps that centre each sprite in its cell. */
export const detectGrid = (file: string | Buffer, fps = DEFAULT_GRID.fps, loop: AnimGrid['loop'] = 'loop') => fitGrid(file, { fps, loop })

/** Set the grid of the version a card shows (a setting of the version, like its crop). */
export function setGrid(p: Project, stack: string, grid: Partial<AnimGrid>) {
  const s = p.stack(stack)
  const img = s?.active_image ? p.image(s.active_image) : null
  if (!s || !img || img.media?.type !== 'animation') throw new Error('Not an animation card')
  const g = cleanGrid({ ...gridOf(img.media), ...grid })
  const media = { ...img.media, meta: { ...g } as Record<string, unknown> }
  p.setMedia(img.id, media)
  const size = versionCardSize({ ...img, media })
  p.updateStack(stack, { ...size, ...keepCentre(s, size) })
  p.touch()
  return g
}

const keepCentre = (s: StackRow, size: { w: number; h: number }) => (s.x != null && s.w ? { x: s.x + (s.w - size.w) / 2 } : {})

/** Detect grid on the version a card shows. */
export async function redetectGrid(p: Project, stack: string) {
  const s = p.stack(stack)
  const img = s?.active_image ? p.image(s.active_image) : null
  if (!s || !img || img.media?.type !== 'animation') throw new Error('Not an animation card')
  const old = gridOf(img.media)!
  const g = await detectGrid(p.imagePath(img), old.fps, old.loop)
  // The guess replaces the margins and gaps set before.
  return setGrid(p, stack, { mx: 0, my: 0, gx: 0, gy: 0, ...g })
}

/** Make frames consistent: the frames of the version shown lined up on what they share (frames.ts alignFrames), as a
 *  new version with the same grid. No AI: pixels are only moved, so transparency and detail stay as they were. Returns
 *  the new version and the one before it (for undo), or no version when nothing needed to move. */
export async function alignAnimation(p: Project, stack: string) {
  const s = p.stack(stack)
  const img = s?.active_image ? p.image(s.active_image) : null
  const g = gridOf(img?.media)
  if (!s || !img || !g) throw new Error('Not an animation card')
  if (g.count < 2) throw new Error('There is only one frame')
  const a = await alignFrames(p.imagePath(img), g)
  // A pixel either way is rounding, not a frame out of place.
  if (a.most <= 1) return { image: null, prev: img.id, most: a.most }
  const v = await p.addImage({
    data: a.png, op: 'edit', stack, parents: [img.id], prompt: 'Make frames consistent', media: animMedia(g),
    params: { animation_edit: 'align', moves: a.moves },
  })
  p.updateStack(stack, { active_image: v.id })
  p.touch()
  return { image: v.id, prev: img.id, most: a.most }
}

/** An image card's picture as a sprite sheet: a new animation card beside it (from it), grid detected. */
export async function useAsSheet(p: Project, stack: string) {
  const s = p.stack(stack)
  const img = s?.active_image ? p.image(s.active_image) : null
  if (!s || !img) throw new Error('This card has no picture')
  const grid = await detectGrid(p.imagePath(img))
  const n = p.insertStack(`${s.label || s.id} animation`, { kind: 'animation', label: `${s.label || 'Image'} · animation`, origin: s.id })
  const v = await p.addImage({ data: Buffer.alloc(0), file: img.file, op: 'branch', stack: n.id, parents: [img.id], prompt: img.prompt, media: animMedia(grid) })
  p.updateStack(n.id, { active_image: v.id })
  placeBeside(p, s.id, [{ id: n.id, ...versionCardSize(v) }])
  p.touch()
  return n.id
}

// -- generation ---------------------------------------------------------------------------------------------------------

/** What the image model is told about the grid. */
export const sheetPrompt = (cols: number, rows: number, transparent: boolean) =>
  `A sprite sheet of ${cols * rows} animation frames in a grid of ${cols} columns × ${rows} rows of equal cells: the same subject in ` +
  'every cell, at the same size and position, frames of one smooth animation in reading order (left to right, top to bottom), ' +
  `nothing crossing a cell border, no gutters, labels, numbers or frame lines, ${transparent ? 'transparent' : 'plain flat'} background.`

/** The listed aspect nearest a grid of square cells. */
function aspectFor(cols: number, rows: number): Aspect {
  const r = Math.log(cols / rows)
  const off = (a: Aspect) => Math.abs(Math.log(aspectRatio(a)) - r)
  return ASPECTS.reduce((best, a) => (off(a) < off(best) ? a : best), '1:1' as Aspect)
}

export interface AnimGenPayload {
  stack: string
  text: string
  display?: string
  styles: string[]
  refs: string[]
  cols: number
  rows: number
  quality: string
  model?: string
  transparent: boolean
  /** Project context modules picked in the prompt bar. */
  context?: string[]
}

queue.register<AnimGenPayload>('animation_generate', {
  async run(p, g) {
    if (!p.stack(g.stack)) return
    const aspect = aspectFor(g.cols, g.rows)
    const resolved = assemblePrompt({ text: `${g.text}\n${sheetPrompt(g.cols, g.rows, g.transparent)}`, styles: getPresets(g.styles), aspect, transparent: g.transparent, refs: g.refs.length })
    p.updateStack(g.stack, { status: 'Drawing the frames…' })
    p.touch()
    const model = roleRef('image', g.model)
    const r = aspectRatio(aspect)
    const ctx = await pickContext(p, { kinds: ['animation'], picked: g.context, stack: g.stack, prompt: g.display ?? g.text })
    const out = await generateImage({
      prompt: resolved, images: [...g.refs.map((id) => p.imagePath(id)), ...ctx.refs], model: model, quality: g.quality, transparent: g.transparent, guide: ctx.guide,
      size: r > 1.2 ? '1536x1024' : r < 0.83 ? '1024x1536' : '1024x1024',
    })
    const png = await fitAspect(out.png, r, g.transparent ? 'pad' : 'crop')
    const grid = cleanGrid({ cols: g.cols, rows: g.rows, count: g.cols * g.rows, fps: DEFAULT_GRID.fps, loop: 'loop' })
    const img = await p.addImage({
      data: png, op: 'generate', stack: g.stack, parents: g.refs, prompt: g.display ?? g.text, resolved, media: animMedia(grid),
      params: { animation: { cols: g.cols, rows: g.rows }, quality: g.quality, image_model: model, transparent: g.transparent, styles: g.styles, context: ctx.used.length ? ctx.used : undefined, revised_prompt: out.revisedPrompt, usage: out.usage, approximate: out.approximate },
    })
    const cur = p.stack(g.stack)!
    const size = versionCardSize(img)
    p.updateStack(g.stack, { active_image: img.id, busy: false, status: '', error: '', ...size, ...keepCentre(cur, size) })
    p.touch()
  },
  fail: (p, { stack }, error) => {
    p.updateStack(stack, { busy: false, status: '', error })
    p.touch()
  },
})

/** Make animation on an image card: a new animation card beside it, drawn by the image model from the card's picture. */
export function makeAnimation(p: Project, stack: string, o: { text?: string; cols?: number; rows?: number; quality?: string; model?: string }) {
  const s = p.stack(stack)
  if (!s?.active_image) throw new Error('This card has no picture')
  const cols = Math.max(1, Math.min(8, Math.round(o.cols ?? 4)))
  const rows = Math.max(1, Math.min(8, Math.round(o.rows ?? 2)))
  const n = p.insertStack(`${s.label || s.id} animation`, { kind: 'animation', label: `${s.label || 'Image'} · animation`, origin: s.id, busy: true, status: 'Queued' })
  const r = aspectRatio(aspectFor(cols, rows))
  placeBeside(p, s.id, [{ id: n.id, ...cardSize(r >= 1 ? 1000 / cols : (1000 * r) / cols, r >= 1 ? 1000 / r / rows : 1000 / rows) }])
  p.touch()
  const text = (o.text?.trim() || 'A short idle loop') + '. Animate the subject of the attached image, keeping its design, colours and style exactly.'
  queue.enqueue(p, 'Make animation', `${s.label || 'Animation'} ready`, [{
    type: 'animation_generate',
    payload: { stack: n.id, text, display: o.text?.trim() || 'Make animation', styles: [], refs: [s.active_image], cols, rows, quality: o.quality || getSettings().quality, model: o.model, transparent: true } satisfies AnimGenPayload,
  }])
  return n.id
}

// -- edits ----------------------------------------------------------------------------------------------------------------

interface AnimEditPayload {
  stack: string
  /** The version edited. */
  source: string
  kind: 'frame'
  /** Which frame, and what to change. */
  frame?: number
  text?: string
  quality: string
  model?: string
}

queue.register<AnimEditPayload>('animation_edit', {
  async run(p, e) {
    const src = p.image(e.source)
    const s = p.stack(e.stack)
    const g = gridOf(src?.media)
    // A job queued for the AI Make frames consistent (now alignAnimation) has nothing left to do.
    if (!src || !s || !g || e.kind !== 'frame') {
      if (s) p.updateStack(e.stack, { busy: false, status: '' })
      return
    }
    const model = roleRef('image', e.model)
    const transparent = (await sharp(p.imagePath(src)).metadata()).hasAlpha ?? false
    const i = Math.max(0, Math.min(g.count - 1, Math.round(e.frame ?? 0)))
    p.updateStack(e.stack, { status: `Editing frame ${i + 1}…` })
    p.touch()
    const r = frameRect(g, src.w, src.h, i)
    const box = { left: Math.round(r.x), top: Math.round(r.y), width: Math.max(1, Math.round(r.w)), height: Math.max(1, Math.round(r.h)) }
    const cell = await sharp(p.imagePath(src)).extract(box).png().toBuffer()
    const prompt = `${e.text?.trim() || 'Fix this frame'}. This is one frame of a sprite animation: keep the subject's design, size, position, colours and style, change only what is asked.`
    const out = await generateImage({ prompt, images: [{ data: cell, mime: 'image/png' }], model: model, quality: e.quality, transparent })
    const fitted = await sharp(await fitAspect(out.png, box.width / box.height, transparent ? 'pad' : 'crop')).resize(box.width, box.height, { fit: 'fill' }).png().toBuffer()
    // The new cell replaces the old one exactly (cleared first, so transparency stays transparent).
    const clear = await sharp({ create: { width: box.width, height: box.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer()
    let png = await sharp(p.imagePath(src)).ensureAlpha().composite([{ input: clear, left: box.left, top: box.top, blend: 'dest-out' }, { input: fitted, left: box.left, top: box.top }]).png().toBuffer()
    if (!transparent) png = await sharp(png).flatten({ background: '#000000' }).png().toBuffer()
    const img = await p.addImage({
      data: png, op: 'edit', stack: e.stack, parents: [src.id], prompt: `Frame ${(e.frame ?? 0) + 1}: ${e.text ?? ''}`,
      resolved: prompt, media: animMedia(g), params: { animation_edit: e.kind, frame: e.frame, quality: e.quality, image_model: model, approximate: out.approximate },
    })
    p.updateStack(e.stack, { active_image: img.id, busy: false, status: '', error: '' })
    p.touch()
  },
  fail: (p, { stack }, error) => {
    p.updateStack(stack, { busy: false, status: '', error })
    p.touch()
  },
})

export function animationEdit(p: Project, stack: string, o: { kind: 'frame'; frame?: number; text?: string; quality?: string; model?: string }) {
  const s = p.stack(stack)
  const img = s?.active_image ? p.image(s.active_image) : null
  if (!s || !img || img.media?.type !== 'animation') throw new Error('Not an animation card')
  if (!o.text?.trim()) throw new Error('Say what to change in the frame')
  p.updateStack(stack, { busy: true, status: 'Queued', error: '' })
  p.touch()
  queue.enqueue(p, 'Edit one frame', `${s.label || 'Animation'} edited`, [{
    type: 'animation_edit', payload: { stack, source: img.id, kind: o.kind, frame: o.frame, text: o.text, quality: o.quality || getSettings().quality, model: o.model } satisfies AnimEditPayload,
  }])
}

// -- export -----------------------------------------------------------------------------------------------------------

export type AnimExport = 'sheet' | 'gif' | 'webp' | 'frames'

const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || 'animation'

/** The frames of a version as raw RGBA, all the same size (the first cell's, rounded). */
async function framesOf(p: Project, img: ImageRow) {
  const g = gridOf(img.media)!
  const file = p.imagePath(img)
  const r0 = frameRect(g, img.w, img.h, 0)
  const fw = Math.max(1, Math.round(r0.w))
  const fh = Math.max(1, Math.round(r0.h))
  const order = Array.from({ length: g.count }, (_, i) => i)
  const seq = g.loop === 'pingpong' && g.count > 2 ? [...order, ...order.slice(1, -1).reverse()] : order
  const frames: Buffer[] = []
  for (let i = 0; i < g.count; i++) {
    const r = frameRect(g, img.w, img.h, i)
    const left = Math.max(0, Math.min(img.w - 1, Math.round(r.x)))
    const top = Math.max(0, Math.min(img.h - 1, Math.round(r.y)))
    frames.push(await sharp(file).extract({ left, top, width: Math.min(fw, img.w - left), height: Math.min(fh, img.h - top) }).ensureAlpha().resize(fw, fh, { fit: 'fill' }).raw().toBuffer())
  }
  return { g, fw, fh, frames, seq }
}

/** One card's animation as files: the sheet and a JSON of its frames (Unity, Godot, Phaser read rects and fps), a GIF,
 *  an animated WebP, or the frames as PNGs. */
export async function exportAnimation(p: Project, stackIds: string[], format: AnimExport) {
  const used = new Set<string>()
  const files: { name: string; data: Buffer }[] = []
  const name = (base: string, ext: string) => {
    let n = `${base}${ext}`
    for (let k = 2; used.has(n); k++) n = `${base}_${k}${ext}`
    used.add(n)
    return n
  }
  for (const id of stackIds) {
    const s = p.stack(id)
    const img = s?.active_image ? p.image(s.active_image) : null
    const g = gridOf(img?.media)
    if (!s || !img || !g) continue
    const base = safe(s.label || s.id)
    if (format === 'sheet') {
      const sheetName = name(base, '.png')
      files.push({ name: sheetName, data: await sharp(p.imagePath(img)).png().toBuffer() })
      const frames = Array.from({ length: g.count }, (_, i) => {
        const r = frameRect(g, img.w, img.h, i)
        return { index: i, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h), duration: Math.round(1000 / g.fps) }
      })
      const meta = { image: sheetName, size: { w: img.w, h: img.h }, grid: { cols: g.cols, rows: g.rows }, count: g.count, fps: g.fps, loop: g.loop, frames }
      files.push({ name: name(base, '.json'), data: Buffer.from(JSON.stringify(meta, null, 2) + '\n') })
      continue
    }
    const { fw, fh, frames, seq } = await framesOf(p, img)
    if (format === 'frames') {
      for (const [i, f] of frames.entries()) files.push({ name: name(`${base}_${String(i + 1).padStart(3, '0')}`, '.png'), data: await sharp(f, { raw: { width: fw, height: fh, channels: 4 } }).png().toBuffer() })
      continue
    }
    const all = Buffer.concat(seq.map((i) => frames[i]))
    const anim = sharp(all, { raw: { width: fw, height: fh * seq.length, channels: 4, pageHeight: fh } })
    const delay = Array(seq.length).fill(Math.round(1000 / g.fps))
    const data = format === 'gif' ? await anim.gif({ delay, loop: 0 }).toBuffer() : await anim.webp({ delay, loop: 0, quality: 90 }).toBuffer()
    files.push({ name: name(base, `.${format}`), data })
  }
  if (!files.length) throw new Error('No animation to export')
  return files.length === 1 ? { file: files[0] } : { zip: zip(files) }
}
