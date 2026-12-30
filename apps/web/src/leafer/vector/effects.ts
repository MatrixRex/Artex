/** Effects of vector paths (docs/leafer-migration.md, phase 2 step 7): drop and inner shadows, layer, background and
 *  progressive blur, noise and texture; and the SVG for each, so the saved SVG and PNG match the card.
 *
 *  Drop and inner shadows are Leafer's own `shadow` and `innerShadow` (x, y, blur, spread, colour, blend mode; a drop
 *  shadow can be hidden behind the shape, `box`). The rest go in Leafer's `filter` attribute, one entry per effect
 *  (`type`): Leafer 2.3 declares `blur` and `backgroundBlur` but draws neither (the effect module's background blur is
 *  empty and nothing calls its blur), and its filter module is a stub waiting for a plugin we don't have. So this file
 *  is that plugin: it fills in Leafer's `Filter` module, which Leafer calls after drawing a path with a `filter` on a
 *  canvas of its own (`current`, holding the path with its shadows) over the canvas it goes onto (`origin`, holding
 *  what is under it). In that order, whatever order the list has:
 *  - noise: grains (mono, duo or multi colour, a size and a density) over the shape's fill and stroke;
 *  - texture: the layer's pixels moved by a random amount (size of the grains, radius), optionally clipped to the shape;
 *  - layer blur, then progressive blur (from no blur to the blur along a direction, between a start and an end; drawn as
 *    eight blur levels faded into each other);
 *  - background blur: what is under the shape, blurred, inside the shape (under the layer).
 *  A blur's value is a radius, as for shadows: the Gaussian's deviation is half of it. Grains are in the path's units
 *  and follow it (they don't turn with it). The random grains come from a seed kept on the effect, so the SVG gets the
 *  same ones (as pictures). */
import { Filter, type IUI } from 'leafer-editor'
import { parseColor, hex6 } from './paint'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = Record<string, any>
type Box = { x: number; y: number; width: number; height: number }
interface Mat {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

export type EffectType = 'drop' | 'inner' | 'blur' | 'backgroundBlur' | 'progressiveBlur' | 'noise' | 'texture'
export const EFFECT_TYPES: EffectType[] = ['drop', 'inner', 'blur', 'backgroundBlur', 'progressiveBlur', 'noise', 'texture']
export const EFFECT_LABELS: Record<EffectType, string> = {
  drop: 'Drop shadow', inner: 'Inner shadow', blur: 'Layer blur', backgroundBlur: 'Background blur', progressiveBlur: 'Progressive blur', noise: 'Noise', texture: 'Texture',
}
/** Effect attributes on a path (the style panel's undo snapshot lists them). */
export const EFFECT_KEYS = ['shadow', 'innerShadow', 'filter'] as const
type Key = (typeof EFFECT_KEYS)[number]
const FILTERS = ['blur', 'backgroundBlur', 'progressiveBlur', 'noise', 'texture'] as const

export type NoiseMode = 'mono' | 'duo' | 'multi'

/** One effect of a path: where it is kept (attribute and index) and its settings. */
export interface EffectRef {
  key: Key
  i: number
  type: EffectType
  v: Obj
}

const list = (v: unknown): Obj[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v as Obj] : [])
const keyOf = (t: EffectType): Key => (t === 'drop' ? 'shadow' : t === 'inner' ? 'innerShadow' : 'filter')
const seed = () => (Math.random() * 2 ** 31) | 0

/** A path's effects, in panel order: drop shadows, inner shadows, then its filters. */
export function effectsOf(p: IUI): EffectRef[] {
  const out: EffectRef[] = []
  list(p.shadow).forEach((v, i) => out.push({ key: 'shadow', i, type: 'drop', v }))
  list(p.innerShadow).forEach((v, i) => out.push({ key: 'innerShadow', i, type: 'inner', v }))
  list(p.filter).forEach((v, i) => (FILTERS as readonly string[]).includes(v.type) && out.push({ key: 'filter', i, type: v.type, v }))
  return out
}

/** The colours a new shadow or noise starts with (the second: duo noise's other colour). */
export const EFFECT_COLOR = '#00000040'
export const EFFECT_COLOR2 = '#ffffff40'

/** Settings a new effect starts with. */
export function newEffect(t: EffectType): Obj {
  switch (t) {
    case 'drop':
      return { x: 0, y: 4, blur: 8, spread: 0, color: EFFECT_COLOR }
    case 'inner':
      return { x: 0, y: 2, blur: 4, spread: 0, color: EFFECT_COLOR }
    case 'blur':
    case 'backgroundBlur':
      return { type: t, blur: 8 }
    case 'progressiveBlur':
      return { type: t, blur: 16, angle: 90, start: 0, end: 1 }
    case 'noise':
      return { type: t, mode: 'mono', size: 2, density: 0.5, color: EFFECT_COLOR, color2: EFFECT_COLOR2, seed: seed() }
    case 'texture':
      return { type: t, size: 2, radius: 2, clip: true, seed: seed() }
  }
}

function put(p: IUI, key: Key, items: Obj[]) {
  ;(p as unknown as Obj)[key] = items.length ? items : undefined
}

/** Add an effect; one layer blur, background blur, progressive blur, noise and texture each at most. */
export function addEffect(p: IUI, t: EffectType) {
  const key = keyOf(t)
  const items = list((p as unknown as Obj)[key])
  if (key === 'filter' && items.some((f) => f.type === t)) return
  put(p, key, [...items, newEffect(t)])
}

export function setEffect(p: IUI, ref: { key: Key; i: number }, patch: Obj) {
  const items = list((p as unknown as Obj)[ref.key]).map((v, i) => (i === ref.i ? { ...v, ...patch } : v))
  put(p, ref.key, items)
}

export function removeEffect(p: IUI, ref: { key: Key; i: number }) {
  put(p, ref.key, list((p as unknown as Obj)[ref.key]).filter((_, i) => i !== ref.i))
}

const on = (v: Obj) => v.visible !== false

/** Effects that make a doc need a layer of its own (as for blend modes): background blur reads what is under it. */
export function usesBackdrop(root: IUI): boolean {
  for (const c of root.children ?? []) {
    if (list(c.filter).some((f) => f.type === 'backgroundBlur' && on(f))) return true
    if ([...list(c.shadow), ...list(c.innerShadow)].some((s) => on(s) && s.blendMode && s.blendMode !== 'normal' && s.blendMode !== 'pass-through')) return true
    if (c.children?.length && usesBackdrop(c)) return true
  }
  return false
}

// -- random grains ------------------------------------------------------------------------------------------------------

/** Grains per side of the repeated tile. */
const TILE = 128

function rng(s: number) {
  let a = s >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const tiles = new Map<string, { canvas: HTMLCanvasElement; data: Uint8ClampedArray; url?: string }>()

function makeTile(key: string, fill: (px: Uint8ClampedArray) => void) {
  let t = tiles.get(key)
  if (t) return t
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = TILE
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(TILE, TILE)
  fill(img.data)
  ctx.putImageData(img, 0, 0)
  t = { canvas, data: img.data }
  if (tiles.size > 64) tiles.clear()
  tiles.set(key, t)
  return t
}

const rgba = (v: unknown) => parseColor(v) ?? { r: 0, g: 0, b: 0, a: 1 }

/** A noise tile: one pixel per grain, a grain shows with the chance `density`. */
function noiseTile(f: Obj) {
  const mode: NoiseMode = f.mode ?? 'mono'
  const density = Math.max(0, Math.min(1, f.density ?? 0.5))
  const c1 = rgba(f.color ?? EFFECT_COLOR)
  const c2 = rgba(f.color2 ?? EFFECT_COLOR2)
  return makeTile(`n${f.seed}|${mode}|${density}|${f.color}|${f.color2}`, (px) => {
    const r = rng(f.seed ?? 1)
    for (let i = 0; i < TILE * TILE; i++) {
      const shows = r() < density
      const c = mode === 'multi' ? { r: r() * 255, g: r() * 255, b: r() * 255, a: c1.a } : shows ? c1 : mode === 'duo' ? c2 : null
      if (!c || (mode === 'multi' && !shows)) continue
      px.set([c.r, c.g, c.b, Math.round(c.a * 255)], i * 4)
    }
  })
}

/** A displacement tile for texture: red and green are the move across and down (0.5 is none). */
function moveTile(f: Obj) {
  return makeTile(`t${f.seed}`, (px) => {
    const r = rng(f.seed ?? 1)
    for (let i = 0; i < TILE * TILE; i++) px.set([Math.floor(r() * 256), Math.floor(r() * 256), 0, 255], i * 4)
  })
}

/** A tile as a PNG, each grain `k` pixels wide (nearest neighbour), for the SVG. */
function tileURL(t: { canvas: HTMLCanvasElement; url?: string }, k: number) {
  if (t.url) return t.url
  const c = document.createElement('canvas')
  c.width = c.height = TILE * k
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(t.canvas, 0, 0, c.width, c.height)
  return (t.url = c.toDataURL('image/png'))
}

// -- Leafer's filter module -------------------------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
type Canvas = any
type Shape = any
/* eslint-enable @typescript-eslint/no-explicit-any */

const sigma = (blur: number) => Math.max(0, blur || 0) / 2

/** The shape (fill and stroke) of the path drawn on a canvas like `current`, in world place. */
function shapeAlpha(current: Canvas, shape: Shape): Canvas {
  const t = current.getSameCanvas()
  t.resetTransform()
  if (shape.worldCanvas) t.copyWorld(shape.worldCanvas)
  else t.copyWorld(shape.canvas, shape.shapeBounds, shape.bounds)
  return t
}

/** A canvas's pixels drawn blurred onto another (pixel coordinates). */
function drawBlurred(to: Canvas, from: Canvas, px: number, op: GlobalCompositeOperation = 'source-over') {
  const ctx = to.context as CanvasRenderingContext2D
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalCompositeOperation = op
  if (px > 0) ctx.filter = `blur(${px}px)`
  ctx.drawImage(from.view, 0, 0)
  ctx.restore()
}

function clearAll(c: Canvas) {
  const ctx = c.context as CanvasRenderingContext2D
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, c.view.width, c.view.height)
  ctx.restore()
}

function copyOf(c: Canvas): Canvas {
  const t = c.getSameCanvas()
  t.resetTransform()
  drawBlurred(t, c, 0)
  return t
}

/** Box bounds of a path through a matrix, as an axis-aligned box. */
export function outerBox(b: Box, m: Mat): Box {
  const xs: number[] = []
  const ys: number[] = []
  for (const [x, y] of [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]) {
    xs.push(m.a * x + m.c * y + m.e)
    ys.push(m.b * x + m.d * y + m.f)
  }
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** The line a progressive blur runs along, across a box: from its start to its end (fractions of the box's extent along
 *  the angle). */
export function progressLine(f: Obj, box: Box) {
  const a = ((f.angle ?? 90) * Math.PI) / 180
  const ux = Math.cos(a)
  const uy = Math.sin(a)
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  const half = (Math.abs(ux) * box.width + Math.abs(uy) * box.height) / 2
  const at = (t: number) => ({ x: cx + ux * half * (2 * t - 1), y: cy + uy * half * (2 * t - 1) })
  return { from: at(f.start ?? 0), to: at(f.end ?? 1) }
}

/** Blur levels of a progressive blur (the first is no blur); level i is faded in between `fade(i)` [from, to] as
 *  fractions of the line. */
export const LEVELS = 8
export const fade = (i: number) => [(i - 1) / (LEVELS - 1), i / (LEVELS - 1)]

function noise(f: Obj, ui: IUI, w: Mat, current: Canvas, shape: Shape) {
  const t = noiseTile(f)
  const pr = current.pixelRatio
  const k = Math.hypot(w.a, w.b) * Math.max(0.01, f.size ?? 2) * pr
  const n = current.getSameCanvas()
  const ctx = n.context as CanvasRenderingContext2D
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.imageSmoothingEnabled = false
  const pat = ctx.createPattern(t.canvas, 'repeat')!
  pat.setTransform(new DOMMatrix([k, 0, 0, k, w.e * pr, w.f * pr]))
  ctx.fillStyle = pat
  ctx.fillRect(0, 0, n.view.width, n.view.height)
  ctx.globalCompositeOperation = 'destination-in'
  const a = shapeAlpha(current, shape)
  ctx.drawImage(a.view, 0, 0)
  ctx.restore()
  a.recycle()
  drawBlurred(current, n, 0)
  n.recycle()
  void ui
}

function texture(f: Obj, ui: IUI, w: Mat, current: Canvas, shape: Shape) {
  const t = moveTile(f)
  const pr = current.pixelRatio
  const ctx = current.context as CanvasRenderingContext2D
  const W = current.view.width
  const H = current.view.height
  const r = outerBox(ui.__layout.renderBounds, w)
  const x0 = Math.max(0, Math.floor(r.x * pr))
  const y0 = Math.max(0, Math.floor(r.y * pr))
  const x1 = Math.min(W, Math.ceil((r.x + r.width) * pr))
  const y1 = Math.min(H, Math.ceil((r.y + r.height) * pr))
  if (x1 <= x0 || y1 <= y0) return
  const s = Math.hypot(w.a, w.b)
  const grain = Math.max(0.01, f.size ?? 2) * s * pr
  const scale = 2 * Math.max(0, f.radius ?? 0) * s * pr
  const src = ctx.getImageData(0, 0, W, H).data
  const out = ctx.createImageData(x1 - x0, y1 - y0)
  const od = out.data
  const ox = w.e * pr
  const oy = w.f * pr
  for (let y = y0; y < y1; y++) {
    const gy = ((Math.floor((y + 0.5 - oy) / grain) % TILE) + TILE) % TILE
    for (let x = x0; x < x1; x++) {
      const gx = ((Math.floor((x + 0.5 - ox) / grain) % TILE) + TILE) % TILE
      const g = (gy * TILE + gx) * 4
      const sx = x + Math.trunc(scale * (t.data[g] / 255 - 0.5))
      const sy = y + Math.trunc(scale * (t.data[g + 1] / 255 - 0.5))
      if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue
      const si = (sy * W + sx) * 4
      const di = ((y - y0) * (x1 - x0) + (x - x0)) * 4
      od[di] = src[si]
      od[di + 1] = src[si + 1]
      od[di + 2] = src[si + 2]
      od[di + 3] = src[si + 3]
    }
  }
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.putImageData(out, x0, y0)
  if (f.clip !== false) {
    const a = shapeAlpha(current, shape)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(a.view, 0, 0)
    a.recycle()
  }
  ctx.restore()
}

function layerBlur(f: Obj, w: Mat, current: Canvas) {
  const px = sigma(f.blur) * Math.hypot(w.a, w.b) * current.pixelRatio
  if (!px) return
  const src = copyOf(current)
  clearAll(current)
  drawBlurred(current, src, px)
  src.recycle()
}

function progressiveBlur(f: Obj, ui: IUI, w: Mat, current: Canvas) {
  const pr = current.pixelRatio
  const max = sigma(f.blur) * Math.hypot(w.a, w.b) * pr
  if (!max) return
  const { from, to } = progressLine(f, outerBox(ui.__layout.boxBounds, w))
  const src = copyOf(current)
  const level = current.getSameCanvas()
  level.resetTransform()
  for (let i = 1; i < LEVELS; i++) {
    clearAll(level)
    drawBlurred(level, src, (max * i) / (LEVELS - 1))
    const ctx = level.context as CanvasRenderingContext2D
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    const [a, b] = fade(i)
    const g = ctx.createLinearGradient(from.x * pr, from.y * pr, to.x * pr, to.y * pr)
    g.addColorStop(a, 'rgba(0,0,0,0)')
    g.addColorStop(b, 'rgba(0,0,0,1)')
    ctx.globalCompositeOperation = 'destination-in'
    ctx.fillStyle = g
    ctx.fillRect(0, 0, level.view.width, level.view.height)
    ctx.restore()
    drawBlurred(current, level, 0)
  }
  level.recycle()
  src.recycle()
}

function backgroundBlur(f: Obj, w: Mat, current: Canvas, origin: Canvas, shape: Shape) {
  if (!origin) return
  const px = sigma(f.blur) * Math.hypot(w.a, w.b) * current.pixelRatio
  const b = current.getSameCanvas()
  b.resetTransform()
  drawBlurred(b, origin, px)
  const a = shapeAlpha(current, shape)
  drawBlurred(b, a, 0, 'destination-in')
  a.recycle()
  drawBlurred(current, b, 0, 'destination-over')
  b.recycle()
}

Object.assign(Filter, {
  list: {},
  register() {},
  apply(filters: Obj[], ui: IUI, world: Mat, current: Canvas, origin: Canvas, shape: Shape) {
    const get = (t: string) => filters.find((f) => f.type === t)
    const f = { noise: get('noise'), texture: get('texture'), blur: get('blur'), progressive: get('progressiveBlur'), back: get('backgroundBlur') }
    if (f.noise) noise(f.noise, ui, world, current, shape)
    if (f.texture) texture(f.texture, ui, world, current, shape)
    if (f.blur) layerBlur(f.blur, world, current)
    if (f.progressive) progressiveBlur(f.progressive, ui, world, current)
    if (f.back) backgroundBlur(f.back, world, current, origin, shape)
  },
  getSpread(filters: Obj[]) {
    let s = 0
    for (const f of filters) {
      if (f.type === 'blur' || f.type === 'progressiveBlur') s = Math.max(s, 3 * sigma(f.blur))
      else if (f.type === 'texture') s = Math.max(s, f.radius ?? 0)
    }
    return s
  },
})

// -- SVG ----------------------------------------------------------------------------------------------------------------

const num = (v: number) => +v.toFixed(4)
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const rect = (b: Box) => `x="${num(b.x)}" y="${num(b.y)}" width="${num(b.width)}" height="${num(b.height)}"`
const grow = (b: Box, d: number): Box => ({ x: b.x - d, y: b.y - d, width: b.width + 2 * d, height: b.height + 2 * d })
const colorAttrs = (name: string, v: unknown) => {
  const c = rgba(v)
  return `${name}-color="${hex6(c)}"${c.a < 1 ? ` ${name}-opacity="${num(c.a)}"` : ''}`
}
const blendStyle = (b: unknown) => (b && b !== 'normal' && b !== 'pass-through' ? ` style="mix-blend-mode:${b}"` : '')

interface SvgDefs {
  list: string[]
  id(kind: string): string
}

/** What doc.ts hands over for one path: its parts (in the path's own units), placed with `m` in the doc. */
export interface ItemSVG {
  ui: IUI
  /** Path to doc. */
  m: Mat
  opacity: number
  /** The fill as drawn (with its blend mode), the stroke with arrowheads, and the shape Leafer draws for effects. */
  fill: string[]
  stroke: string[]
  shape: string[]
  /** An outside stroke Leafer draws under the fill. */
  strokeFirst?: boolean
  /** Render bounds in the doc. */
  render: Box
  /** Ids of what is drawn under it so far (for background blur). */
  below: string[]
}

const placed = (m: Mat, els: string[]) =>
  m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0 ? els : [`<g transform="matrix(${[m.a, m.b, m.c, m.d, m.e, m.f].map(num).join(' ')})">`, ...els.map((s) => `  ${s}`), '</g>']

const wrapIn = (open: string, els: string[]) => [open, ...els.map((s) => `  ${s}`), '</g>']

/** True when a path has effects to draw. */
export function hasEffects(ui: IUI) {
  return effectsOf(ui).some((e) => on(e.v))
}

/** One path with its effects as SVG elements in doc units, matching Leafer's drawing (see the Filter module above):
 *  drop shadows, fill, inner shadows, stroke, noise; texture, layer blur and progressive blur over all of that; and the
 *  background blur under it. Leafer draws a path with effects as one layer, so its opacity is on the whole. */
export function effectSVG(it: ItemSVG, defs: SvgDefs): string[] {
  const { ui, m } = it
  const effects = effectsOf(ui).filter((e) => on(e.v))
  const filters = effects.filter((e) => e.key === 'filter')
  const sx = Math.hypot(m.a, m.b)
  const sy = Math.hypot(m.c, m.d)
  const region = grow(it.render, 2)

  // The shape, placed in the doc, for shadows and masks.
  const shapeId = defs.id('shape')
  defs.list.push(...wrapIn(`<g id="${shapeId}">`, placed(m, it.shape)))
  const use = `<use href="#${shapeId}"/>`
  let alphaMask = ''
  const shapeMask = () => {
    if (alphaMask) return alphaMask
    alphaMask = defs.id('a')
    defs.list.push(`<mask id="${alphaMask}" mask-type="alpha" maskUnits="userSpaceOnUse" ${rect(region)}>${use}</mask>`)
    return alphaMask
  }
  const filter = (body: string, box: Box = region) => {
    const id = defs.id('f')
    defs.list.push(`<filter id="${id}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" ${rect(box)} color-interpolation-filters="sRGB">${body}</filter>`)
    return id
  }
  const flood = (color: string) => filter(`<feFlood flood-color="${color}"/><feComposite in2="SourceAlpha" operator="in"/>`)
  // Leafer's spread scales the shape about the centre of its stroke box (in the doc), by the spread on each side.
  const spreadAt = (spread: number) => {
    if (!spread) return null
    const lb = ui.__layout.strokeBounds
    const b = outerBox(lb, m)
    const kx = 1 + (2 * spread) / (lb.width || 1)
    const ky = 1 + (2 * spread) / (lb.height || 1)
    const cx = b.x + b.width / 2
    const cy = b.y + b.height / 2
    return `matrix(${num(kx)} 0 0 ${num(ky)} ${num(cx - kx * cx)} ${num(cy - ky * cy)})`
  }
  const moved = (s: Obj, sign: 1 | -1) => {
    const t = spreadAt((s.spread || 0) * sign)
    return t ? `<g transform="${t}">${use}</g>` : use
  }
  const shadowBlur = (s: Obj) => `<feGaussianBlur in="SourceAlpha" stdDeviation="${num(sigma(s.blur) * sx)}"/><feOffset dx="${num((s.x || 0) * sx)}" dy="${num((s.y || 0) * sy)}" result="o"/>`

  const out: string[] = []
  for (const e of effects.filter((e) => e.type === 'drop')) {
    const s = e.v
    const f = filter(`${shadowBlur(s)}<feFlood ${colorAttrs('flood', s.color)}/><feComposite in2="o" operator="in"/>`)
    let el = `<g filter="url(#${f})">${moved(s, 1)}</g>`
    if (s.box) {
      // Hidden behind the shape: the shape is cut out of it.
      const mk = defs.id('m')
      defs.list.push(`<mask id="${mk}" maskUnits="userSpaceOnUse" ${rect(region)}><rect ${rect(region)} fill="#fff"/><g filter="url(#${flood('#000')})">${use}</g></mask>`)
      el = `<g mask="url(#${mk})">${el}</g>`
    }
    out.push(s.blendMode && s.blendMode !== 'normal' ? `<g${blendStyle(s.blendMode)}>${el}</g>` : el)
  }
  if (it.strokeFirst) out.push(...placed(m, it.stroke))
  out.push(...placed(m, it.fill))
  for (const e of effects.filter((e) => e.type === 'inner')) {
    const s = e.v
    // The shape less its shadow (moved, blurred, shrunk by the spread), filled with the colour: as a luminance mask, the
    // shape in white with the shadow in black over it.
    const mk = defs.id('m')
    defs.list.push(`<mask id="${mk}" maskUnits="userSpaceOnUse" ${rect(region)}><g filter="url(#${flood('#fff')})">${use}</g><g filter="url(#${filter(shadowBlur(s))})">${moved(s, -1)}</g></mask>`)
    const c = rgba(s.color)
    out.push(`<rect ${rect(region)} fill="${hex6(c)}"${c.a < 1 ? ` fill-opacity="${num(c.a)}"` : ''} mask="url(#${mk})"${blendStyle(s.blendMode)}/>`)
  }
  if (!it.strokeFirst) out.push(...placed(m, it.stroke))
  const noiseF = filters.find((e) => e.type === 'noise')?.v
  if (noiseF) {
    const g = Math.max(0.01, noiseF.size ?? 2) * sx
    const id = defs.id('p')
    const size = TILE * g
    defs.list.push(
      `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${num(m.e)}" y="${num(m.f)}" width="${num(size)}" height="${num(size)}"><image href="${esc(tileURL(noiseTile(noiseF), 4))}" width="${num(size)}" height="${num(size)}" preserveAspectRatio="none" style="image-rendering:pixelated"/></pattern>`,
    )
    out.push(`<rect ${rect(region)} fill="url(#${id})" mask="url(#${shapeMask()})"/>`)
  }

  let body = out
  const tex = filters.find((e) => e.type === 'texture')?.v
  if (tex) {
    const g = Math.max(0.01, tex.size ?? 2) * sx
    const size = TILE * g
    const f = filter(
      `<feImage href="${esc(tileURL(moveTile(tex), 4))}" x="${num(m.e)}" y="${num(m.f)}" width="${num(size)}" height="${num(size)}" preserveAspectRatio="none" style="image-rendering:pixelated" result="t"/>` +
        `<feTile in="t" result="map"/><feDisplacementMap in="SourceGraphic" in2="map" scale="${num(2 * Math.max(0, tex.radius ?? 0) * sx)}" xChannelSelector="R" yChannelSelector="G"/>`,
    )
    body = wrapIn(`<g filter="url(#${f})">`, body)
    if (tex.clip !== false) body = wrapIn(`<g mask="url(#${shapeMask()})">`, body)
  }
  const blur = filters.find((e) => e.type === 'blur')?.v
  if (blur && sigma(blur.blur)) body = wrapIn(`<g filter="url(#${filter(`<feGaussianBlur stdDeviation="${num(sigma(blur.blur) * sx)}"/>`)})">`, body)
  const prog = filters.find((e) => e.type === 'progressiveBlur')?.v
  if (prog && sigma(prog.blur)) {
    const id = defs.id('l')
    defs.list.push(...wrapIn(`<g id="${id}">`, body))
    const { from, to } = progressLine(prog, outerBox(ui.__layout.boxBounds, m))
    body = [`<use href="#${id}"/>`]
    for (let i = 1; i < LEVELS; i++) {
      const [a, b] = fade(i)
      const gid = defs.id('g')
      const mk = defs.id('m')
      defs.list.push(
        `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${num(from.x)}" y1="${num(from.y)}" x2="${num(to.x)}" y2="${num(to.y)}"><stop offset="${num(a)}" stop-opacity="0"/><stop offset="${num(b)}"/></linearGradient>`,
        `<mask id="${mk}" mask-type="alpha" maskUnits="userSpaceOnUse" ${rect(region)}><rect ${rect(region)} fill="url(#${gid})"/></mask>`,
      )
      const f = filter(`<feGaussianBlur stdDeviation="${num((sigma(prog.blur) * sx * i) / (LEVELS - 1))}"/>`)
      body.push(`<g mask="url(#${mk})"><g filter="url(#${f})"><use href="#${id}"/></g></g>`)
    }
  }
  const back = filters.find((e) => e.type === 'backgroundBlur')?.v
  if (back && it.below.length) {
    const s = sigma(back.blur) * sx
    const f = filter(`<feGaussianBlur stdDeviation="${num(s)}"/>`, grow(region, 3 * s))
    body = [`<g mask="url(#${shapeMask()})"><g filter="url(#${f})">${it.below.map((id) => `<use href="#${id}"/>`).join('')}</g></g>`, ...body]
  }
  if (it.opacity < 1) body = wrapIn(`<g opacity="${num(it.opacity)}">`, body)
  return body
}
