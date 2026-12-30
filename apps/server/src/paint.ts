/** Paint layers (docs/leafer-migration.md, phase 3). Each image version can carry raster layers painted on the board,
 *  at the picture's full size: PNG files under paint/ with an order, opacity, blend mode and visibility. A cropped
 *  version's layers are at the uncropped size (versionCrop.ts): the crop is only a window over them, so cropping
 *  again, wider or elsewhere, never loses paint. Unlike images,
 *  a layer changes while it is painted: each save writes a new file (so a cached copy is never stale) and removes the
 *  one before. Apply flattens the visible layers over the picture into a new version, drawn with the canvas's own
 *  compositing formulas so it matches the board. */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import type { PaintBlend, PaintLayer, PaintLayers } from '@studio/core'
import { decodeDataUrl } from './imaging.ts'
import { newId, type Project } from './project.ts'
import { cropAt, cropOfImage, cropVersion } from './versionCrop.ts'

/** The canvas's blend modes (globalCompositeOperation, Leafer's blendMode). */
export const BLENDS = new Set<PaintBlend>([
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light',
  'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
])

interface Row {
  id: string
  image: string
  stack: string
  name: string
  file: string
  opacity: number
  blend: string
  sort: number
  visible: number
  stamp: number
}

const toLayer = (r: Row): PaintLayer => ({
  id: r.id, name: r.name, file: r.file, opacity: r.opacity, blend: (BLENDS.has(r.blend as PaintBlend) ? r.blend : 'normal') as PaintBlend, visible: !!r.visible,
})

const rows = (p: Project, image: string) => p.db.prepare('SELECT * FROM paint_layers WHERE image = ? ORDER BY sort').all(image) as unknown as Row[]

/** The layers of an image version, bottom first (null: none). */
export function paintLayers(p: Project, image: string): PaintLayers | null {
  const r = rows(p, image)
  if (!r.length) return null
  return { stamp: Math.max(...r.map((x) => x.stamp)), layers: r.map(toLayer) }
}

export interface SavePaint {
  stack: string
  image: string
  /** Every layer, bottom first; png (a data URL) only for layers whose pixels changed. Layers left out are removed. */
  layers: { id: string; name?: string; opacity?: number; blend?: string; visible?: boolean; png?: string }[]
}

const MAX = 60 * 1024 * 1024

export async function savePaint(p: Project, b: SavePaint): Promise<PaintLayers | null> {
  await paintReady(p)
  const img = p.image(b.image)
  if (!img || img.stack !== b.stack) throw new Error('That version is not in this card')
  if (!Array.isArray(b.layers)) throw new Error('Bad paint layers')
  const { w, h } = layerSize(img.params, img)
  const old = new Map(rows(p, img.id).map((r) => [r.id, r]))
  const stamp = Date.now()
  const written: string[] = []
  const gone: string[] = []
  const next: Row[] = []
  for (const [i, l] of b.layers.entries()) {
    if (typeof l?.id !== 'string' || !/^[\w-]{1,40}$/.test(l.id)) throw new Error('Bad paint layer id')
    const prev = old.get(l.id)
    let file = prev?.file ?? ''
    if (typeof l.png === 'string') {
      if (l.png.length > MAX) throw new Error('Paint layer too large')
      const data = decodeDataUrl(l.png)
      const meta = await sharp(data).metadata()
      if (meta.format !== 'png' || meta.width !== w || meta.height !== h) throw new Error(`A paint layer must be a ${w}×${h} PNG`)
      file = `paint/${l.id}-${stamp.toString(36)}${newId().slice(0, 4)}.png`
      fs.writeFileSync(path.join(p.folder, file), data)
      written.push(file)
      if (prev?.file) gone.push(prev.file)
    }
    if (!file) throw new Error('A new paint layer needs its pixels')
    const opacity = typeof l.opacity === 'number' && Number.isFinite(l.opacity) ? Math.max(0, Math.min(1, l.opacity)) : (prev?.opacity ?? 1)
    const blend = typeof l.blend === 'string' && BLENDS.has(l.blend as PaintBlend) ? l.blend : (prev?.blend ?? 'normal')
    const visible = typeof l.visible === 'boolean' ? (l.visible ? 1 : 0) : (prev?.visible ?? 1)
    const name = typeof l.name === 'string' ? l.name.slice(0, 80) : (prev?.name ?? `Layer ${i + 1}`)
    const changed = !prev || l.png || prev.opacity !== opacity || prev.blend !== blend || prev.visible !== visible || prev.name !== name || prev.sort !== i
    next.push({ id: l.id, image: img.id, stack: b.stack, name, file, opacity, blend, sort: i, visible, stamp: changed ? stamp : prev.stamp })
    old.delete(l.id)
  }
  for (const r of old.values()) gone.push(r.file)
  p.db.exec('BEGIN')
  try {
    p.db.prepare('DELETE FROM paint_layers WHERE image = ?').run(img.id)
    const ins = p.db.prepare('INSERT INTO paint_layers (id, image, stack, name, file, opacity, blend, sort, visible, stamp) VALUES (?,?,?,?,?,?,?,?,?,?)')
    for (const r of next) ins.run(r.id, r.image, r.stack, r.name, r.file, r.opacity, r.blend, r.sort, r.visible, r.stamp)
    p.db.exec('COMMIT')
  } catch (e) {
    p.db.exec('ROLLBACK')
    for (const f of written) fs.rmSync(path.join(p.folder, f), { force: true })
    throw e
  }
  for (const f of gone) if (f.startsWith('paint/')) fs.rmSync(path.join(p.folder, f), { force: true })
  p.touch()
  const out = paintLayers(p, img.id)
  // Removing every layer still changes the board: say so with a stamp.
  return out ?? { stamp, layers: [] }
}

/** The size of a version's paint layers: the uncropped picture's. */
export function layerSize(params: Record<string, unknown>, img: { w: number; h: number }) {
  const c = cropOfImage(params)
  return c ? { w: c.w, h: c.h } : { w: img.w, h: img.h }
}

const ready = new WeakMap<Project, Promise<void>>()

/** Layers saved before crops became a window over them were cut to the crop: put them back at the uncropped size,
 *  where the crop sits (what an old crop cut away stays empty). Once per open project; paint routes wait for it. */
export function paintReady(p: Project): Promise<void> {
  let r = ready.get(p)
  if (!r) {
    r = padCutLayers(p).catch((e) => console.log(`[paint] ${p.id}: cut layers not put back: ${(e as Error).message}`))
    ready.set(p, r)
  }
  return r
}

async function padCutLayers(p: Project) {
  const images = p.db.prepare('SELECT DISTINCT image FROM paint_layers').all() as { image: string }[]
  let n = 0
  for (const { image } of images) {
    const img = p.image(image)
    const crop = img && cropOfImage(img.params)
    if (!img || !crop) continue
    const [left, top] = cropAt(crop)
    for (const r of rows(p, image)) {
      const full = path.join(p.folder, r.file)
      const meta = await sharp(full).metadata().catch(() => null)
      if (!meta || (meta.width === crop.w && meta.height === crop.h)) continue
      const part = await sharp(full).ensureAlpha().extract({ left: 0, top: 0, width: Math.min(meta.width!, crop.w - left), height: Math.min(meta.height!, crop.h - top) }).png().toBuffer()
      const file = `paint/${r.id}-${Date.now().toString(36)}${newId().slice(0, 4)}.png`
      await sharp({ create: { width: crop.w, height: crop.h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([{ input: part, left, top }])
        .png()
        .toFile(path.join(p.folder, file))
      p.db.prepare('UPDATE paint_layers SET file = ? WHERE id = ? AND image = ?').run(file, r.id, image)
      fs.rmSync(full, { force: true })
      n++
    }
  }
  if (n) {
    console.log(`[paint] ${p.id}: ${n} cut layer${n > 1 ? 's' : ''} put back at the uncropped size`)
    p.touch()
  }
}

/** Remove the layers of images that are gone (purge). */
export function removePaint(p: Project, image: string) {
  for (const r of rows(p, image)) fs.rmSync(path.join(p.folder, r.file), { force: true })
  p.db.prepare('DELETE FROM paint_layers WHERE image = ?').run(image)
}

// -- flattening ------------------------------------------------------------------------------------------------------
// libvips' blend modes do not match the canvas's (they differ by up to a quarter of the range on an opaque picture),
// so sharp only decodes and encodes, and the layers are drawn here with the W3C compositing formulas the canvas uses:
//   Cs' = (1 - ab) Cs + ab B(Cb, Cs);  co = as Cs' + (1 - as) ab Cb;  ao = as + ab (1 - as)

type Sep = (b: number, s: number) => number
const hardLight: Sep = (b, s) => (s <= 0.5 ? b * 2 * s : screen(b, 2 * s - 1))
const screen: Sep = (b, s) => b + s - b * s
const softD = (b: number) => (b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b))
const SEPARABLE: Partial<Record<PaintBlend, Sep>> = {
  multiply: (b, s) => b * s,
  screen,
  overlay: (b, s) => hardLight(s, b),
  darken: Math.min,
  lighten: Math.max,
  'color-dodge': (b, s) => (b === 0 ? 0 : s === 1 ? 1 : Math.min(1, b / (1 - s))),
  'color-burn': (b, s) => (b === 1 ? 1 : s === 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  'hard-light': hardLight,
  'soft-light': (b, s) => (s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * (softD(b) - b)),
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
}

type RGB = [number, number, number]
const lum = (c: RGB) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]
function clipColor(c: RGB): RGB {
  const l = lum(c)
  const n = Math.min(c[0], c[1], c[2])
  const x = Math.max(c[0], c[1], c[2])
  let out = c
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n)) as RGB
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as RGB
  return out
}
const setLum = (c: RGB, l: number) => {
  const d = l - lum(c)
  return clipColor([c[0] + d, c[1] + d, c[2] + d])
}
const sat = (c: RGB) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2])
function setSat(c: RGB, s: number): RGB {
  const idx = [0, 1, 2].sort((a, b) => c[a] - c[b])
  const [lo, mid, hi] = idx
  const out: RGB = [0, 0, 0]
  if (c[hi] > c[lo]) {
    out[mid] = ((c[mid] - c[lo]) * s) / (c[hi] - c[lo])
    out[hi] = s
  }
  return out
}
const NON_SEPARABLE: Partial<Record<PaintBlend, (b: RGB, s: RGB) => RGB>> = {
  hue: (b, s) => setLum(setSat(s, sat(b)), lum(b)),
  saturation: (b, s) => setLum(setSat(b, sat(s)), lum(b)),
  color: (b, s) => setLum(s, lum(b)),
  luminosity: (b, s) => setLum(b, lum(s)),
}

/** Draw `top` (straight 8-bit RGBA) over `dst` (straight float RGBA, 0..1) at `opacity` with a blend mode. */
export function blendInto(dst: Float32Array, top: Uint8Array | Buffer, opacity: number, blend: PaintBlend) {
  const sep = SEPARABLE[blend]
  const non = NON_SEPARABLE[blend]
  const cb: RGB = [0, 0, 0]
  const cs: RGB = [0, 0, 0]
  for (let i = 0; i < dst.length; i += 4) {
    const as = (top[i + 3] / 255) * opacity
    if (as <= 0) continue
    const ab = dst[i + 3]
    // The canvas keeps both as premultiplied 8-bit: the same rounding keeps the steep modes (dodge, burn) in step.
    const a8 = top[i + 3]
    const b8 = Math.round(ab * 255)
    for (let k = 0; k < 3; k++) {
      cb[k] = b8 ? Math.round(dst[i + k] * b8) / b8 : dst[i + k]
      cs[k] = Math.round((top[i + k] * a8) / 255) / a8
    }
    let mixed: RGB = cs
    if (ab > 0 && (sep || non)) {
      const b: RGB = non ? non(cb, cs) : [sep!(cb[0], cs[0]), sep!(cb[1], cs[1]), sep!(cb[2], cs[2])]
      mixed = [(1 - ab) * cs[0] + ab * b[0], (1 - ab) * cs[1] + ab * b[1], (1 - ab) * cs[2] + ab * b[2]]
    }
    const ao = as + ab * (1 - as)
    for (let k = 0; k < 3; k++) dst[i + k] = (as * mixed[k] + (1 - as) * ab * cb[k]) / ao
    dst[i + 3] = ao
  }
}

/** The uncropped picture with its visible layers drawn over it, bottom first, as the board shows them. */
export async function flattenPaint(p: Project, image: string): Promise<Buffer> {
  const img = p.image(image)
  if (!img) throw new Error('No such image')
  const crop = cropOfImage(img.params)
  const { data, info } = await sharp(crop ? path.join(p.folder, crop.file) : p.imagePath(img)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const w = info.width
  const h = info.height
  const acc = new Float32Array(w * h * 4)
  for (let i = 0; i < acc.length; i++) acc[i] = data[i] / 255
  for (const l of rows(p, image)) {
    if (!l.visible || l.opacity <= 0) continue
    const top = await sharp(path.join(p.folder, l.file)).ensureAlpha().resize(w, h, { fit: 'fill' }).raw().toBuffer()
    blendInto(acc, top, l.opacity, (BLENDS.has(l.blend as PaintBlend) ? l.blend : 'normal') as PaintBlend)
  }
  const out = Buffer.alloc(acc.length)
  for (let i = 0; i < acc.length; i++) out[i] = Math.round(Math.max(0, Math.min(1, acc[i])) * 255)
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()
}

/** Apply: the flattened picture becomes a new version of the card, made active. The layers stay on the old version
 *  (like Apply marks), so the new version starts clean. It is flattened uncropped and takes the same crop, so what
 *  the crop leaves out is still there to crop back to. */
export async function applyPaint(p: Project, stack: string, image: string) {
  const s = p.stack(stack)
  const img = p.image(image)
  if (!s || !img || img.stack !== stack) throw new Error('That version is not in this card')
  await paintReady(p)
  if (!rows(p, image).some((r) => r.visible && r.opacity > 0)) throw new Error('Nothing painted to apply')
  const data = await flattenPaint(p, image)
  const out = await p.addImage({ data, op: 'paint', stack, parents: [image], prompt: img.prompt, params: { paintedOn: image }, ext: '.png' })
  const crop = cropOfImage(img.params)
  if (crop) await cropVersion(p, stack, out.id, crop.box.split(',').map(Number) as [number, number, number, number])
  p.updateStack(stack, { active_image: out.id })
  p.touch()
  return { image: out.id }
}
