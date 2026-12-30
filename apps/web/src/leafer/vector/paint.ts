/** Fills and strokes of vector paths (docs/leafer-migration.md, phase 2 step 6): which kind a Leafer paint is, new
 *  paints for the style panel, and the SVG for each, so the saved SVG and PNG match the card.
 *
 *  Paints are Leafer's own paint objects. Solid, linear, radial and angular are Leafer paints as they are. Leafer has
 *  no diamond gradient: a diamond is an image paint (`mode: 'stretch'`) of a gradient drawn here, with its stops kept on
 *  the paint (`diamond`) so the panel can redraw it. An image fill is an image paint (cover, fit or stretch) of a
 *  picked file, scaled down to 1024 px and kept in the doc as a data URL; a pattern is an image paint repeated
 *  (`mode: 'repeat'`) of a drawn tile (dots, stripes, grid, checker; `pattern` keeps which) or of a picked image.
 *  Image paints keep their pixel size (`iw`, `ih`) so the SVG can place them without waiting for them to load.
 *
 *  In the SVG, linear and radial gradients are <linearGradient>/<radialGradient> in <defs> with Leafer's own
 *  transform (a radial fill is stretched to the box); SVG has no angular gradient, so an angular paint is drawn to an
 *  image the way Leafer's canvas draws it and used as a <pattern>, as are diamonds and images. Leafer applies a
 *  gradient's transform to fills only, not strokes, and so does the SVG. */
import { AroundHelper, PaintGradient, PaintImage, Platform, type IUI } from 'leafer-editor'
import type { Matrix } from './geometry'

export type PaintKind = 'none' | 'solid' | 'linear' | 'radial' | 'angular' | 'diamond' | 'image' | 'pattern'
export const FILL_KINDS: PaintKind[] = ['none', 'solid', 'linear', 'radial', 'angular', 'diamond', 'image', 'pattern']
export const STROKE_KINDS: PaintKind[] = ['none', 'solid', 'linear', 'radial', 'angular']
export const isGradient = (k: PaintKind) => k === 'linear' || k === 'radial' || k === 'angular' || k === 'diamond'

/** A gradient stop; colour as #rrggbb or #rrggbbaa. */
export interface Stop {
  offset: number
  color: string
}

export const PATTERNS = ['dots', 'stripes', 'grid', 'checker', 'image'] as const
export type PatternPreset = (typeof PATTERNS)[number]

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = Record<string, any>
type Pt = { x: number; y: number }
type Box = { x: number; y: number; width: number; height: number }

// -- colours --------------------------------------------------------------------------------------------------------------

export interface RGBA {
  r: number
  g: number
  b: number
  a: number
}

export function parseColor(v: unknown): RGBA | null {
  if (v && typeof v === 'object' && 'r' in (v as Obj)) {
    const o = v as Obj
    return { r: o.r, g: o.g, b: o.b, a: o.a ?? 1 }
  }
  if (typeof v !== 'string') return null
  const s = v.trim()
  let m = /^#([0-9a-f]{3,8})$/i.exec(s)
  if (m) {
    let h = m[1]
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('')
    if (h.length !== 6 && h.length !== 8) return null
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16)
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 }
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(s)
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat)
    if (p.length >= 3) return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }
  }
  return null
}

const h2 = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')
export const hex6 = (c: RGBA) => `#${h2(c.r)}${h2(c.g)}${h2(c.b)}`
/** #rrggbb, or #rrggbbaa when not opaque. */
export const toHex = (c: RGBA) => hex6(c) + (c.a < 1 ? h2(c.a * 255) : '')
const rgba = (c: RGBA, k = 1) => `rgba(${c.r},${c.g},${c.b},${+(c.a * k).toFixed(4)})`
const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 }

// -- reading paints ---------------------------------------------------------------------------------------------------------

/** The one paint of a fill or stroke (several are not planned; the first visible one counts). */
export function first(v: unknown): unknown {
  if (Array.isArray(v)) return v.find((p) => p && (p as Obj).visible !== false)
  return v
}

export function kindOf(v: unknown): PaintKind {
  const p = first(v)
  if (p === undefined || p === null || p === '' || p === 'none') return 'none'
  if (typeof p === 'string') return 'solid'
  const o = p as Obj
  switch (o.type) {
    case 'solid':
    case 'linear':
    case 'radial':
    case 'angular':
      return o.type
    case 'image':
      return o.diamond ? 'diamond' : o.mode === 'repeat' ? 'pattern' : 'image'
  }
  return 'r' in o ? 'solid' : 'none'
}

export function stopsOf(v: unknown): Stop[] {
  const o = first(v) as Obj | undefined
  const raw = (o && typeof o === 'object' && (o.diamond ?? o.stops)) as unknown[] | undefined
  if (!Array.isArray(raw) || !raw.length) return []
  return raw.map((s, i) => {
    if (typeof s === 'string') return { offset: raw.length > 1 ? i / (raw.length - 1) : 0, color: s }
    const so = s as Obj
    const c = parseColor(so.color)
    return { offset: so.offset ?? 0, color: c ? toHex(c) : String(so.color) }
  })
}

/** The paint's main colour: a solid's, a gradient's first stop, a pattern's ink. */
export function colorOf(v: unknown): RGBA | null {
  const p = first(v)
  if (typeof p === 'string') return parseColor(p)
  const o = p as Obj | undefined
  if (!o || typeof o !== 'object') return null
  if (o.type === 'solid') return parseColor(o.color)
  if ('r' in o) return parseColor(o)
  if (o.pattern?.color) return parseColor(o.pattern.color)
  const s = stopsOf(o)[0]
  return s ? parseColor(s.color) : null
}

export const opacityOf = (v: unknown) => ((first(v) as Obj | undefined)?.opacity as number | undefined) ?? 1
export const blendOf = (v: unknown) => {
  const b = (first(v) as Obj | undefined)?.blendMode as string | undefined
  return b && b !== 'normal' && b !== 'pass-through' ? b : null
}

/** A gradient's from/to as fractions of the box. */
function unitPoint(v: unknown, def: string): Pt {
  const out = { x: 0, y: 0 }
  AroundHelper.toPoint((v ?? def) as never, { x: 0, y: 0, width: 1, height: 1 }, out, true)
  return out
}
const pct = (p: Pt) => ({ type: 'percent', x: +p.x.toFixed(4), y: +p.y.toFixed(4) })

export interface GradientPlace {
  /** Linear: the direction in degrees (0 left to right, 90 top to bottom). */
  angle: number
  /** Radial and angular: the centre, as fractions of the box. */
  cx: number
  cy: number
  /** Radial: the size (1 reaches the box's sides). */
  size: number
  /** Angular: where it starts, in degrees. */
  rotation: number
}

export function placeOf(v: unknown): GradientPlace {
  const o = (first(v) ?? {}) as Obj
  const type = o.type as string
  const from = unitPoint(o.from, type === 'linear' ? 'top' : 'center')
  const to = unitPoint(o.to, 'bottom')
  return {
    angle: Math.round((Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI),
    cx: from.x,
    cy: from.y,
    size: Math.hypot(to.x - from.x, to.y - from.y) * 2,
    rotation: o.rotation ?? 0,
  }
}

/** A gradient paint moved to `place` (only the fields its kind uses). */
export function withPlace(v: unknown, place: Partial<GradientPlace>): Obj {
  const o = { ...((first(v) ?? {}) as Obj) }
  const p = { ...placeOf(o), ...place }
  if (o.type === 'linear') {
    const a = (p.angle * Math.PI) / 180
    o.from = pct({ x: 0.5 - Math.cos(a) / 2, y: 0.5 - Math.sin(a) / 2 })
    o.to = pct({ x: 0.5 + Math.cos(a) / 2, y: 0.5 + Math.sin(a) / 2 })
  } else if (o.type === 'radial') {
    o.from = pct({ x: p.cx, y: p.cy })
    o.to = pct({ x: p.cx, y: p.cy + Math.max(0.001, p.size) / 2 })
  } else if (o.type === 'angular') {
    o.from = pct({ x: p.cx, y: p.cy })
    o.to = pct({ x: p.cx, y: p.cy + 0.5 })
    o.rotation = p.rotation
  }
  return o
}

// -- making paints ----------------------------------------------------------------------------------------------------------

/** Settings every kind keeps when the kind changes. */
function common(prev: unknown): Obj {
  const o = first(prev) as Obj | undefined
  const out: Obj = {}
  if (o && typeof o === 'object') {
    if (o.opacity !== undefined && o.opacity !== 1) out.opacity = o.opacity
    if (o.blendMode) out.blendMode = o.blendMode
  }
  return out
}

/** The paint `prev` turned into `kind`, keeping its colours. Image paints need a picked image (see withImage). */
export function makePaint(kind: PaintKind, prev: unknown): unknown {
  const c = colorOf(prev) ?? BLACK
  const keep = common(prev)
  const old = stopsOf(prev)
  const stops: Stop[] = old.length >= 2 ? old : [{ offset: 0, color: toHex(c) }, { offset: 1, color: toHex({ ...c, a: 0 }) }]
  switch (kind) {
    case 'none':
      return undefined
    case 'solid':
      return { type: 'solid', color: toHex(c), ...keep }
    case 'linear':
      return withPlace({ type: 'linear', stops, ...keep }, { angle: 90 })
    case 'radial':
      return withPlace({ type: 'radial', stops, ...keep }, { cx: 0.5, cy: 0.5, size: 1 })
    case 'angular':
      return withPlace({ type: 'angular', stops, ...keep }, { cx: 0.5, cy: 0.5, rotation: 0 })
    case 'diamond':
      return withStops({ type: 'image', mode: 'stretch', ...keep }, stops)
    case 'pattern':
      return withPattern({ type: 'image', mode: 'repeat', scale: 0.5, ...keep }, { preset: 'dots', color: toHex(c) })
    case 'image':
      return prev
  }
}

/** A gradient (or diamond) with new stops. They keep their order (so a stop being moved stays the one being edited);
 *  Leafer's canvas sorts them, and the SVG and the diamond image do. */
export function withStops(v: unknown, stops: Stop[]): Obj {
  const o = { ...((first(v) ?? {}) as Obj) }
  const s = stops.map((x) => ({ offset: +x.offset.toFixed(4), color: x.color }))
  if (o.diamond !== undefined || (o.type === 'image' && o.mode === 'stretch' && !o.url)) {
    const img = diamondImage(s)
    return { ...o, diamond: s, url: img.url, iw: img.w, ih: img.h }
  }
  return { ...o, stops: s }
}

export interface PatternSpec {
  preset: PatternPreset
  color: string
  src?: { url: string; w: number; h: number }
}

export function patternOf(v: unknown): PatternSpec {
  const p = ((first(v) as Obj | undefined)?.pattern ?? {}) as Obj
  return { preset: p.preset ?? 'image', color: p.color ?? '#000000', ...(p.src ? { src: p.src } : {}) }
}

export function withPattern(v: unknown, pattern: { preset: PatternPreset; color: string; src?: { url: string; w: number; h: number } }): Obj {
  const o = { ...((first(v) ?? {}) as Obj) }
  const prevSrc = (o.pattern as Obj | undefined)?.src
  const src = pattern.src ?? prevSrc
  if (pattern.preset === 'image' && src) return { ...o, url: src.url, iw: src.w, ih: src.h, pattern: { preset: 'image', color: pattern.color, src } }
  const preset = pattern.preset === 'image' ? 'dots' : pattern.preset
  const tile = patternTile(preset, pattern.color)
  return { ...o, url: tile.url, iw: tile.w, ih: tile.h, pattern: { preset, color: pattern.color, ...(src ? { src } : {}) } }
}

/** An image fill (cover, fit or stretch) of a picked image, keeping the paint's mode, opacity and blend. */
export function withImage(prev: unknown, img: { url: string; w: number; h: number }): Obj {
  const o = first(prev) as Obj | undefined
  const mode = kindOf(prev) === 'image' ? o?.mode ?? 'cover' : 'cover'
  return { type: 'image', url: img.url, iw: img.w, ih: img.h, mode, ...common(prev) }
}

export function withProps(v: unknown, props: Obj): Obj {
  const o = { ...((first(v) ?? {}) as Obj), ...props }
  for (const k of Object.keys(props)) if (props[k] === undefined) delete o[k]
  return o
}

/** A stroke's paint as the fill of its outline (outline stroke), looking the same: a gradient keeps its place on the
 *  page though the box changes (`from`: the stroke's box, `to`: the outline's), and since Leafer stretches a fill's
 *  radial or angular gradient to the box and turns an angular one to its direction (strokes get neither), `stretch`
 *  and the angular `rotation` undo that. */
export function strokeAsFill(v: unknown, from: Box, to: Box): unknown {
  const one = (p: unknown): unknown => {
    if (!p || typeof p !== 'object') return p
    const o = { ...(p as Obj) }
    if (o.type !== 'linear' && o.type !== 'radial' && o.type !== 'angular') return o
    const a = abs(o.from, o.type === 'linear' ? 'top' : 'center', from)
    const b = abs(o.to, 'bottom', from)
    const frac = (q: Pt) => pct({ x: to.width ? (q.x - to.x) / to.width : 0.5, y: to.height ? (q.y - to.y) / to.height : 0.5 })
    o.from = frac(a)
    o.to = frac(b)
    if (o.type !== 'linear') {
      o.stretch = to.width ? to.height / to.width : 1
      if (o.type === 'angular') {
        const turn = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + ((Platform as Obj).conicGradientRotate90 ? 90 : 0)
        o.rotation = +(((o.rotation ?? 0) - turn) % 360).toFixed(4)
      }
    }
    return o
  }
  return Array.isArray(v) ? v.map(one) : one(v)
}

/** A picked file as a data URL, at most 1024 px on its long side (JPEG when it has no transparency). */
export async function loadImageFile(file: File): Promise<{ url: string; w: number; h: number }> {
  const bmp = await createImageBitmap(file)
  const k = Math.min(1, 1024 / Math.max(bmp.width, bmp.height))
  const w = Math.max(1, Math.round(bmp.width * k))
  const h = Math.max(1, Math.round(bmp.height * k))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const px = ctx.getImageData(0, 0, w, h).data
  let opaque = true
  for (let i = 3; i < px.length; i += 4)
    if (px[i] < 255) {
      opaque = false
      break
    }
  return { url: opaque ? c.toDataURL('image/jpeg', 0.9) : c.toDataURL('image/png'), w, h }
}

// -- drawn images: diamonds, pattern tiles, angular gradients for the SVG ------------------------------------------------

function colorAt(stops: { offset: number; c: RGBA }[], t: number): RGBA {
  if (t <= stops[0].offset) return stops[0].c
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]
    const b = stops[i]
    if (t <= b.offset) {
      const k = b.offset > a.offset ? (t - a.offset) / (b.offset - a.offset) : 1
      return { r: a.c.r + (b.c.r - a.c.r) * k, g: a.c.g + (b.c.g - a.c.g) * k, b: a.c.b + (b.c.b - a.c.b) * k, a: a.c.a + (b.c.a - a.c.a) * k }
    }
  }
  return stops[stops.length - 1].c
}

const DIAMOND = 256
const drawn = new Map<string, { url: string; w: number; h: number }>()

/** A diamond gradient over a square (stretched over the box): the first stop in the middle, the last at the sides. */
export function diamondImage(stops: Stop[]) {
  const key = `diamond:${JSON.stringify(stops)}`
  const hit = drawn.get(key)
  if (hit) return hit
  const s = stops.map((x) => ({ offset: x.offset, c: parseColor(x.color) ?? BLACK })).sort((a, b) => a.offset - b.offset)
  const c = document.createElement('canvas')
  c.width = c.height = DIAMOND
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(DIAMOND, DIAMOND)
  const half = DIAMOND / 2
  for (let y = 0; y < DIAMOND; y++)
    for (let x = 0; x < DIAMOND; x++) {
      const t = Math.min(1, Math.abs(x + 0.5 - half) / half + Math.abs(y + 0.5 - half) / half)
      const col = s.length ? colorAt(s, t) : BLACK
      const i = (y * DIAMOND + x) * 4
      img.data[i] = col.r
      img.data[i + 1] = col.g
      img.data[i + 2] = col.b
      img.data[i + 3] = Math.round(col.a * 255)
    }
  ctx.putImageData(img, 0, 0)
  const out = { url: c.toDataURL('image/png'), w: DIAMOND, h: DIAMOND }
  drawn.set(key, out)
  return out
}

const TILE = 32

/** A pattern tile in one colour on transparent. */
export function patternTile(preset: Exclude<PatternPreset, 'image'>, color: string) {
  const key = `tile:${preset}:${color}`
  const hit = drawn.get(key)
  if (hit) return hit
  const c = document.createElement('canvas')
  c.width = c.height = TILE
  const ctx = c.getContext('2d')!
  ctx.fillStyle = ctx.strokeStyle = color
  const T = TILE
  if (preset === 'dots') {
    ctx.beginPath()
    ctx.arc(T / 2, T / 2, T * 0.2, 0, Math.PI * 2)
    ctx.fill()
  } else if (preset === 'stripes') {
    // Diagonal, drawn three times so they join across tiles.
    ctx.lineWidth = T * 0.25
    for (const o of [-T, 0, T]) {
      ctx.beginPath()
      ctx.moveTo(o, T)
      ctx.lineTo(o + T, 0)
      ctx.stroke()
    }
  } else if (preset === 'grid') {
    ctx.fillRect(0, 0, T, 2)
    ctx.fillRect(0, 0, 2, T)
  } else {
    ctx.fillRect(0, 0, T / 2, T / 2)
    ctx.fillRect(T / 2, T / 2, T / 2, T / 2)
  }
  const out = { url: c.toDataURL('image/png'), w: T, h: T }
  drawn.set(key, out)
  return out
}

/** An angular gradient drawn over `area` as Leafer's canvas draws it (`transform`: Leafer's gradient transform). */
function angularImage(o: Obj, box: Box, area: Box, fill: boolean) {
  const k = Math.min(4, 1024 / Math.max(area.width, area.height, 1))
  const w = Math.max(1, Math.round(area.width * k))
  const h = Math.max(1, Math.round(area.height * k))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.setTransform(w / area.width, 0, 0, h / area.height, (-area.x * w) / area.width, (-area.y * h) / area.height)
  const from = abs(o.from, 'center', box)
  const to = abs(o.to, 'bottom', box)
  if (fill) {
    const t = (PaintGradient as unknown as Obj).getTransform(box, from, to, o.stretch || 1, (Platform as Obj).conicGradientRotate90) as Matrix | undefined
    if (t) ctx.transform(t.a, t.b, t.c, t.d, t.e, t.f)
  }
  const g = ctx.createConicGradient(((o.rotation ?? 0) * Math.PI) / 180, from.x, from.y)
  for (const s of stopsOf(o)) g.addColorStop(Math.max(0, Math.min(1, s.offset)), rgba(parseColor(s.color) ?? BLACK))
  ctx.fillStyle = g
  ctx.fillRect(-1e5, -1e5, 2e5, 2e5)
  return { url: c.toDataURL('image/png'), w, h }
}

// -- SVG ----------------------------------------------------------------------------------------------------------------

const num = (v: number) => +v.toFixed(4)
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const mat = (m: Matrix) => `matrix(${[m.a, m.b, m.c, m.d, m.e, m.f].map(num).join(' ')})`

function abs(v: unknown, def: string, box: Box): Pt {
  const out = { x: 0, y: 0 }
  AroundHelper.toPoint((v ?? def) as never, box, out)
  return out
}

/** Where SVG defs (gradients, patterns, clips, masks) go while writing one document. */
export class Defs {
  readonly list: string[] = []
  private n = 0
  id(kind: string) {
    return `${kind}${++this.n}`
  }
}

export interface SvgPaint {
  /** A colour, or url(#id). */
  value: string
  opacity: number
}

const stopsSVG = (o: Obj) =>
  stopsOf(o)
    .sort((a, b) => a.offset - b.offset)
    .map((s) => {
      const c = parseColor(s.color) ?? BLACK
      return `<stop offset="${num(Math.max(0, Math.min(1, s.offset)))}" stop-color="${hex6(c)}"${c.a < 1 ? ` stop-opacity="${num(c.a)}"` : ''}/>`
    })
    .join('')

/** An image placed with Leafer's own pattern maths, as a <pattern> (repeated, or one tile over `area`). */
function imagePattern(defs: Defs, o: Obj, box: Box, area: Box): string | null {
  if (!o.url || !o.iw || !o.ih) return null
  const data = PaintImage.getPatternData(o as never, box as never, { width: o.iw, height: o.ih } as never) as { transform?: Matrix }
  const t = data.transform
  const id = defs.id('p')
  const image = `<image width="${o.iw}" height="${o.ih}" preserveAspectRatio="none" href="${esc(o.url)}"`
  if (o.mode === 'repeat')
    defs.list.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="${o.iw}" height="${o.ih}"${t ? ` patternTransform="${mat(t)}"` : ''}>${image}/></pattern>`)
  else
    tile(defs, id, area, `${image}${t ? ` transform="${mat(t)}"` : ''}/>`)
  return id
}

/** One pattern tile over `area` holding `content` in user space (a tile's content is placed from its corner). */
function tile(defs: Defs, id: string, area: Box, content: string) {
  const [x, y] = [num(area.x), num(area.y)]
  defs.list.push(
    `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${x}" y="${y}" width="${num(area.width)}" height="${num(area.height)}"><g transform="translate(${-x} ${-y})">${content}</g></pattern>`,
  )
}

/** A path's fill or stroke for SVG (gradients and patterns go into `defs`). `box`: the path's box (Leafer's
 *  boxBounds); `spread`: how far a stroke reaches out of it. */
export function svgPaint(v: unknown, attr: 'fill' | 'stroke', box: Box, spread: number, defs: Defs): SvgPaint | null {
  const p = first(v)
  const kind = kindOf(p)
  if (kind === 'none') return null
  const o = (typeof p === 'object' ? p : {}) as Obj
  const op = o.opacity ?? 1
  if (kind === 'solid') {
    const raw = typeof p === 'string' ? p : o.type === 'solid' ? o.color : o
    const c = parseColor(raw)
    return c ? { value: hex6(c), opacity: c.a * op } : { value: String(raw), opacity: op }
  }
  const area = spread ? { x: box.x - spread, y: box.y - spread, width: box.width + spread * 2, height: box.height + spread * 2 } : box
  if (kind === 'linear') {
    const a = abs(o.from, 'top', box)
    const b = abs(o.to, 'bottom', box)
    const id = defs.id('g')
    defs.list.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${num(a.x)}" y1="${num(a.y)}" x2="${num(b.x)}" y2="${num(b.y)}">${stopsSVG(o)}</linearGradient>`)
    return { value: `url(#${id})`, opacity: op }
  }
  if (kind === 'radial') {
    const a = abs(o.from, 'center', box)
    const b = abs(o.to, 'bottom', box)
    const t = attr === 'fill' ? ((PaintGradient as unknown as Obj).getTransform(box, a, b, o.stretch, true) as Matrix | undefined) : undefined
    const id = defs.id('g')
    defs.list.push(
      `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${num(a.x)}" cy="${num(a.y)}" r="${num(Math.hypot(b.x - a.x, b.y - a.y))}" fx="${num(a.x)}" fy="${num(a.y)}"${t ? ` gradientTransform="${mat(t)}"` : ''}>${stopsSVG(o)}</radialGradient>`,
    )
    return { value: `url(#${id})`, opacity: op }
  }
  if (kind === 'angular') {
    const img = angularImage(o, box, area, attr === 'fill')
    const id = defs.id('p')
    tile(defs, id, area, `<image x="${num(area.x)}" y="${num(area.y)}" width="${num(area.width)}" height="${num(area.height)}" preserveAspectRatio="none" href="${img.url}"/>`)
    return { value: `url(#${id})`, opacity: op }
  }
  const id = imagePattern(defs, o, box, area)
  return id ? { value: `url(#${id})`, opacity: op } : null
}

/** Whether any path in a doc uses a blend mode (the doc is then drawn on its own layer, as the SVG is). */
export function usesBlend(root: IUI): boolean {
  for (const c of root.children ?? []) {
    if (blendOf(c.fill)) return true
    if (c.children?.length && usesBlend(c)) return true
  }
  return false
}
