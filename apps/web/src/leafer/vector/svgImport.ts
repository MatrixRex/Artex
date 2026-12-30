/** SVG import (docs/leafer-migration.md, phase 2 step 9): an SVG file → vector items for a doc.
 *
 *  Paper.js reads the document (geometry.importSVG: shapes become paths, `<use>` and symbols are copied in, clip paths
 *  become clip children); this file turns that tree into the doc's own items: paths with their fills and strokes
 *  (solid, linear and radial gradients), plain groups (structure.ts) with their opacity, and clip paths as vector masks.
 *  Transforms are baked into the paths (strokes scaled with them) unless a stroked path is skewed or stretched unevenly;
 *  that one keeps its matrix. Paints are read from the page's computed styles (so `<style>` sheets, inheritance and
 *  `currentColor` count), and gradients from their elements, as SVG defines them: object-bounding-box units and
 *  gradientTransform included (Leafer's radial gradient is an ellipse along any direction; a focal point is dropped).
 *  Masks become Leafer masks (luminance or alpha) and embedded images rectangles with an image fill. Text, filters and
 *  patterns aren't imported (they are counted, so the caller can say so). */
import { Group, Path, type IUI } from 'leafer-editor'
import * as G from './geometry'
import { parseColor, toHex, type RGBA } from './paint'

type Obj = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Skipped {
  text: number
  mask: number
  filter: number
  pattern: number
}
export interface Imported {
  /** The items, in the SVG's own units, placed on its artboard (0,0 = its top-left corner). */
  items: IUI[]
  w: number
  h: number
  skipped: Skipped
}

const ID: G.Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
const apply = (m: G.Matrix, p: G.Pt): G.Pt => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f })

/** Rotation and an even scale (a mirror allowed): what can be baked into a stroked path. */
function similar(m: G.Matrix) {
  const k = Math.max(Math.abs(m.a), Math.abs(m.b), Math.abs(m.c), Math.abs(m.d), 1e-9) * 1e-6
  return (Math.abs(m.a - m.d) < k && Math.abs(m.b + m.c) < k) || (Math.abs(m.a + m.d) < k && Math.abs(m.b - m.c) < k)
}

const lengthOf = (v: string | null, ref: number, bbox: boolean, def: string): number => {
  const s = (v ?? def).trim()
  const n = parseFloat(s)
  if (!Number.isFinite(n)) return lengthOf(null, ref, bbox, def)
  return s.endsWith('%') ? (bbox ? n / 100 : (n / 100) * ref) : n
}

/** The SVG's artboard: width and height, else its viewBox, else 300 × 150 (as a browser draws it). */
function artboardOf(root: SVGSVGElement): { w: number; h: number } {
  const vb = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(parseFloat)
  const hasVB = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0
  const size = (attr: string, i: number, def: number) => {
    const v = root.getAttribute(attr)
    const n = v && !v.trim().endsWith('%') ? parseFloat(v) : NaN
    return Number.isFinite(n) && n > 0 ? n : hasVB ? vb[i] : def
  }
  let w = size('width', 2, 300)
  let h = size('height', 3, 150)
  // One size given: the other follows the viewBox's proportions.
  if (hasVB && root.getAttribute('width') && !root.getAttribute('height')) h = (w * vb[3]) / vb[2]
  if (hasVB && root.getAttribute('height') && !root.getAttribute('width')) w = (h * vb[2]) / vb[3]
  return { w, h }
}

// -- paints ---------------------------------------------------------------------------------------------------------

const hex = (c: RGBA, k = 1) => toHex({ ...c, a: c.a * k })
const fromSvgColor = (c: G.SvgColor): RGBA => ({ r: c.r * 255, g: c.g * 255, b: c.b * 255, a: c.a })

/** A gradient as the SVG spec defines it: its points in gradient space, and the matrix from there to the element's
 *  units (object bounding box and gradientTransform). */
interface GradientDef {
  radial: boolean
  stops: { offset: number; color: RGBA }[]
  p1: G.Pt
  p2: G.Pt
  c: G.Pt
  r: number
  /** Gradient space → the element's own units. */
  m: G.Matrix
}

/** A gradient element read with its href chain (attributes and stops come from the first element that has them). */
function gradientDef(el: Element, find: (id: string) => Element | null, box: G.Rect | null, view: { w: number; h: number }): GradientDef | null {
  const chain: Element[] = []
  for (let e: Element | null = el; e && chain.length < 16 && !chain.includes(e); ) {
    chain.push(e)
    const href: string | null = e.getAttribute('href') ?? e.getAttribute('xlink:href') ?? e.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
    e = href?.startsWith('#') ? find(href.slice(1)) : null
  }
  const attr = (name: string) => chain.find((e) => e.hasAttribute(name))?.getAttribute(name) ?? null
  const radial = el.localName === 'radialGradient'
  const bbox = attr('gradientUnits') !== 'userSpaceOnUse'
  if (bbox && (!box || !box.width || !box.height)) return null
  const stopEls = chain.map((e) => [...e.children].filter((k) => k.localName === 'stop')).find((s) => s.length) ?? []
  let last = 0
  const stops = stopEls.map((s) => {
    const cs = getComputedStyle(s)
    const c = parseColor(cs.stopColor) ?? { r: 0, g: 0, b: 0, a: 1 }
    const op = parseFloat(cs.stopOpacity)
    const raw = s.getAttribute('offset') ?? '0'
    let offset = parseFloat(raw) / (raw.trim().endsWith('%') ? 100 : 1)
    offset = Math.max(last, Math.min(1, Number.isFinite(offset) ? offset : 0))
    last = offset
    return { offset, color: { ...c, a: c.a * (Number.isFinite(op) ? op : 1) } }
  })
  if (!stops.length) return null
  const diag = Math.hypot(view.w, view.h) / Math.SQRT2
  const X = (n: string, def: string) => lengthOf(attr(n), view.w, bbox, def)
  const Y = (n: string, def: string) => lengthOf(attr(n), view.h, bbox, def)
  // gradientTransform, through the SVG DOM's own parser (the first element in the chain that has one).
  let gt = ID
  const tEl = chain.find((e) => e.hasAttribute('gradientTransform')) as SVGGradientElement | undefined
  const t = tEl?.gradientTransform?.baseVal?.consolidate()?.matrix
  if (t) gt = { a: t.a, b: t.b, c: t.c, d: t.d, e: t.e, f: t.f }
  const bm = bbox && box ? { a: box.width, b: 0, c: 0, d: box.height, e: box.x, f: box.y } : ID
  return {
    radial,
    stops,
    p1: { x: X('x1', '0%'), y: Y('y1', '0%') },
    p2: { x: X('x2', '100%'), y: Y('y2', '0%') },
    c: { x: X('cx', '50%'), y: Y('cy', '50%') },
    r: lengthOf(attr('r'), diag, bbox, '50%'),
    m: G.multiply(bm, gt),
  }
}

/** Leafer's place for a point: a fraction of the box (it follows the path when resized), or px from its corner. */
function place(p: G.Pt, box: G.Rect) {
  if (box.width > 1e-9 && box.height > 1e-9) return { type: 'percent', x: +((p.x - box.x) / box.width).toFixed(5), y: +((p.y - box.y) / box.height).toFixed(5) }
  return { x: +(p.x - box.x).toFixed(4), y: +(p.y - box.y).toFixed(4) }
}

/** A gradient as a Leafer paint. `m`: the element's units → the Leafer path's own units; `box`: its box there. */
function gradientPaint(g: GradientDef, m: G.Matrix, box: G.Rect, attr: 'fill' | 'stroke', opacity: number): Obj {
  const T = G.multiply(m, g.m)
  const stops = g.stops.map((s) => ({ offset: +s.offset.toFixed(4), color: hex(s.color) }))
  const out: Obj = { stops }
  if (opacity < 1) out.opacity = +opacity.toFixed(4)
  if (!g.radial) {
    // The gradient runs across lines that T may have turned and sheared: from P1 along T's inverse transpose of the
    // direction, as far as the line where it ends.
    const d = { x: g.p2.x - g.p1.x, y: g.p2.y - g.p1.y }
    const det = T.a * T.d - T.b * T.c || 1e-12
    const n = { x: (T.d * d.x - T.b * d.y) / det, y: (-T.c * d.x + T.a * d.y) / det }
    const nn = n.x * n.x + n.y * n.y || 1e-12
    const k = (d.x * d.x + d.y * d.y) / nn
    const from = apply(T, g.p1)
    return { type: 'linear', from: place(from, box), to: place({ x: from.x + n.x * k, y: from.y + n.y * k }, box), ...out }
  }
  // A circle through T is an ellipse: its axes from the eigenvectors of T·Tᵀ.
  const C = apply(T, g.c)
  const p = T.a * T.a + T.c * T.c
  const q = T.a * T.b + T.c * T.d
  const s = T.b * T.b + T.d * T.d
  const mid = (p + s) / 2
  const dev = Math.hypot((p - s) / 2, q)
  const l1 = mid + dev
  const l2 = Math.max(0, mid - dev)
  const ang = Math.abs(q) < 1e-12 && p >= s ? 0 : Math.abs(q) < 1e-12 ? Math.PI / 2 : Math.atan2(l1 - p, q)
  const a = g.r * Math.sqrt(l1)
  const b = g.r * Math.sqrt(l2)
  if (attr === 'stroke' || !(a > 1e-9)) {
    // Leafer draws a stroke's radial gradient as a circle: the one with the same area.
    const r = Math.sqrt(a * b) || a
    return { type: 'radial', from: place(C, box), to: place({ x: C.x, y: C.y + r }, box), ...out }
  }
  // Leafer: radius |to - from| along from→to, and (w/h)·stretch times that across it.
  const to = { x: C.x + Math.cos(ang) * a, y: C.y + Math.sin(ang) * a }
  const stretch = box.width > 1e-9 && box.height > 1e-9 ? (b / a) * (box.height / box.width) : b / a
  return { type: 'radial', from: place(C, box), to: place(to, box), stretch: +Math.max(1e-4, stretch).toFixed(6), ...out }
}

const matrixOf = (e: Element | null | undefined, attr: 'transform' | 'patternTransform' = 'transform'): G.Matrix => {
  const list = attr === 'transform' ? (e as SVGGraphicsElement | null)?.transform : (e as SVGPatternElement | null)?.patternTransform
  const t = list?.baseVal?.consolidate()?.matrix
  return t ? { a: t.a, b: t.b, c: t.c, d: t.d, e: t.e, f: t.f } : ID
}
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol

/** A pattern that shows one image (as doc.ts writes angular and diamond gradients, image fills and pattern tiles) as a
 *  Leafer image paint: stretched to the box, placed once (normal) or repeated, when it is placed without turning or
 *  shearing. Anything else: null. */
function patternPaint(p: Element, elBox: G.Rect | null, m: G.Matrix, box: G.Rect, ctx: PaintCtx, opacity: number): Obj | null {
  const chain: Element[] = []
  for (let e: Element | null = p; e && chain.length < 16 && !chain.includes(e); ) {
    chain.push(e)
    const href = hrefOf(e)
    e = href.startsWith('#') ? ctx.find(href.slice(1)) : null
  }
  const attr = (name: string) => chain.find((e) => e.hasAttribute(name))?.getAttribute(name) ?? null
  if (attr('viewBox')) return null
  const bbox = attr('patternUnits') !== 'userSpaceOnUse'
  const cbox = attr('patternContentUnits') === 'objectBoundingBox'
  if ((bbox || cbox) && (!elBox || !elBox.width || !elBox.height)) return null
  const eb = elBox ?? { x: 0, y: 0, width: 0, height: 0 }
  const tile = {
    x: bbox ? eb.x + lengthOf(attr('x'), 1, true, '0') * eb.width : lengthOf(attr('x'), ctx.view.w, false, '0'),
    y: bbox ? eb.y + lengthOf(attr('y'), 1, true, '0') * eb.height : lengthOf(attr('y'), ctx.view.h, false, '0'),
    w: bbox ? lengthOf(attr('width'), 1, true, '0') * eb.width : lengthOf(attr('width'), ctx.view.w, false, '0'),
    h: bbox ? lengthOf(attr('height'), 1, true, '0') * eb.height : lengthOf(attr('height'), ctx.view.h, false, '0'),
  }
  if (!(tile.w > 0 && tile.h > 0)) return null
  // Its content: one image, maybe inside groups that move it.
  let el: Element | undefined = chain.find((e) => e.children.length) ?? p
  let inner = ID
  for (let i = 0; i < 8 && el && el.localName !== 'image'; i++) {
    const kids: Element[] = [...el.children].filter((k) => !['title', 'desc', 'metadata'].includes(k.localName))
    if (kids.length !== 1) return null
    el = kids[0]
    if (el.localName === 'g') inner = G.multiply(inner, matrixOf(el))
    else if (el.localName !== 'image') return null
  }
  if (!el || el.localName !== 'image') return null
  const image = el
  const url = hrefOf(image)
  const nat = ctx.sizes.get(url)
  if (!nat) return null
  const num = (a: string, def: number) => {
    const v = parseFloat(image.getAttribute(a) ?? '')
    return Number.isFinite(v) ? v : def
  }
  const iw = num('width', nat.w)
  const ih = num('height', nat.h)
  const none = (image.getAttribute('preserveAspectRatio') ?? '').trim().startsWith('none')
  const k = Math.min(iw / nat.w, ih / nat.h)
  const sx = none ? iw / nat.w : k
  const sy = none ? ih / nat.h : k
  const place: G.Matrix = { a: sx, b: 0, c: 0, d: sy, e: num('x', 0) + (none ? 0 : (iw - nat.w * k) / 2), f: num('y', 0) + (none ? 0 : (ih - nat.h * k) / 2) }
  const content: G.Matrix = cbox ? { a: eb.width, b: 0, c: 0, d: eb.height, e: 0, f: 0 } : ID
  const pt = matrixOf(chain.find((e) => e.hasAttribute('patternTransform')), 'patternTransform')
  // Image pixels → the tile, → the element's units (the tile's content is placed from its corner), → the Leafer path's.
  const ti = G.multiply(G.multiply(content, inner), G.multiply(matrixOf(image), place))
  const P = G.multiply(G.multiply(pt, { a: 1, b: 0, c: 0, d: 1, e: tile.x, f: tile.y }), ti)
  const Q = G.multiply(m, P)
  const tol = 1e-6 * Math.max(1, Math.abs(Q.a), Math.abs(Q.d))
  if (!near(Q.b, 0, tol) || !near(Q.c, 0, tol) || Q.a <= 0 || Q.d <= 0 || !near(pt.b, 0, 1e-9) || !near(pt.c, 0, 1e-9)) return null
  const out: Obj = { type: 'image', url, iw: nat.w, ih: nat.h }
  if (opacity < 1) out.opacity = +opacity.toFixed(4)
  const img = { x: Q.e, y: Q.f, w: nat.w * Q.a, h: nat.h * Q.d }
  const pos = (v: number) => +v.toFixed(4)
  // One tile over the whole element: the image is drawn once.
  const t0 = { x: pt.a * tile.x + pt.e, y: pt.d * tile.y + pt.f, w: pt.a * tile.w, h: pt.d * tile.h }
  const covers = !elBox || (t0.x <= eb.x + 1e-6 && t0.y <= eb.y + 1e-6 && t0.x + t0.w >= eb.x + eb.width - 1e-6 && t0.y + t0.h >= eb.y + eb.height - 1e-6)
  if (covers) {
    const e = 1e-3 * Math.max(1, box.width, box.height)
    if (near(img.x, box.x, e) && near(img.y, box.y, e) && near(img.w, box.width, e) && near(img.h, box.height, e)) return { ...out, mode: 'stretch' }
    return { ...out, mode: 'normal', offset: { x: pos(img.x - box.x), y: pos(img.y - box.y) }, scale: { x: pos(Q.a), y: pos(Q.d) } }
  }
  // Repeated: only when the image fills its tile exactly.
  const e2 = 1e-3 * Math.max(1, tile.w, tile.h)
  if (!near(ti.e, 0, e2) || !near(ti.f, 0, e2) || !near(nat.w * ti.a, tile.w, e2) || !near(nat.h * ti.d, tile.h, e2) || !near(ti.b, 0, 1e-9) || !near(ti.c, 0, 1e-9)) return null
  return { ...out, mode: 'repeat', offset: { x: pos(img.x - box.x), y: pos(img.y - box.y) }, scale: { x: pos(Q.a), y: pos(Q.d) } }
}

interface PaintCtx {
  find: (id: string) => Element | null
  view: { w: number; h: number }
  skipped: Skipped
  /** Natural sizes of the images in paint servers (loaded first). */
  sizes: Map<string, { w: number; h: number }>
}

/** An element's fill or stroke as a Leafer paint: from its computed style (the element known), else as Paper read it.
 *  `m`: the element's units → the Leafer path's; `elBox`: the element's own box (for bounding-box gradients). */
function paintOf(n: G.SvgNode & { kind: 'path' }, attr: 'fill' | 'stroke', m: G.Matrix, box: G.Rect, elBox: G.Rect | null, ctx: PaintCtx): unknown {
  if (n.el) {
    const cs = getComputedStyle(n.el)
    const v = (attr === 'fill' ? cs.fill : cs.stroke).trim()
    const op = parseFloat(attr === 'fill' ? cs.fillOpacity : cs.strokeOpacity)
    const opacity = Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 1
    if (!v || v === 'none') return undefined
    const url = /^url\(\s*["']?#([^"')]+)["']?\s*\)\s*(.*)$/.exec(v)
    if (url) {
      const ref = ctx.find(url[1])
      if (ref && (ref.localName === 'linearGradient' || ref.localName === 'radialGradient')) {
        const g = gradientDef(ref, ctx.find, elBox, ctx.view)
        if (g) return gradientPaint(g, m, box, attr, opacity)
      } else if (ref?.localName === 'pattern') {
        const pp = patternPaint(ref, elBox, m, box, ctx, opacity)
        if (pp) return pp
        ctx.skipped.pattern++
      }
      // A missing or unknown paint server: its fallback colour, if it has one.
      const fb = parseColor(url[2])
      return fb ? hex(fb, opacity) : undefined
    }
    const c = parseColor(v)
    return c ? hex(c, opacity) : undefined
  }
  const spec = attr === 'fill' ? n.style.fill : n.style.stroke
  if (!spec) return undefined
  if (spec.kind === 'solid') return hex(fromSvgColor(spec.color))
  const g: GradientDef = {
    radial: spec.radial,
    stops: spec.stops.map((s) => ({ offset: s.offset, color: fromSvgColor(s.color) })),
    p1: spec.origin,
    p2: spec.destination,
    c: spec.origin,
    r: Math.hypot(spec.destination.x - spec.origin.x, spec.destination.y - spec.origin.y),
    m: ID,
  }
  return gradientPaint(g, m, box, attr, 1)
}

// -- building items -------------------------------------------------------------------------------------------------

const BLENDS = new Set(['multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'])

function withBlend(v: unknown, blend: string): unknown {
  if (!v || !BLENDS.has(blend)) return v
  return typeof v === 'string' ? { type: 'solid', color: v, blendMode: blend } : { ...(v as Obj), blendMode: blend }
}

function pathItem(n: G.SvgNode & { kind: 'path' }, M: G.Matrix, ctx: PaintCtx): Path | null {
  const s = n.style
  const el = n.el
  const stroked = (() => {
    if (!el) return !!s.stroke
    const v = getComputedStyle(el).stroke.trim()
    return !!v && v !== 'none'
  })()
  // Baked into the points unless a stroked path is skewed or stretched unevenly (then it keeps the matrix).
  const keep = stroked && s.strokeWidth > 0 && !similar(M)
  const local = G.parse(n.d)
  if (!local.length) return null
  const cs = keep ? local : G.transform(local, M)
  const d = G.toPathData(cs)
  const box = G.bounds(cs)
  if (!d || !box) return null
  const elBox = G.bounds(local)
  const k = keep ? 1 : Math.sqrt(Math.abs(M.a * M.d - M.b * M.c))
  const toLeafer = keep ? ID : M
  const fill = withBlend(paintOf(n, 'fill', toLeafer, box, elBox, ctx), n.blend)
  const stroke = stroked ? withBlend(paintOf(n, 'stroke', toLeafer, box, elBox, ctx), n.blend) : undefined
  const props: Obj = { path: d, editable: true, editInner: 'ArtexNone', data: { vector: 1 } }
  if (fill) props.fill = fill
  if (stroke && s.strokeWidth > 0) {
    props.stroke = stroke
    props.strokeWidth = +(s.strokeWidth * k).toFixed(4)
    props.strokeCap = s.cap === 'butt' ? 'none' : s.cap
    props.strokeJoin = s.join
    props.miterLimit = s.miterLimit
    const dash = s.dash.filter((x) => Number.isFinite(x) && x >= 0)
    if (dash.length && dash.some((x) => x > 0)) {
      props.dashPattern = (dash.length % 2 ? [...dash, ...dash] : dash).map((x) => +(x * k).toFixed(4))
      if (s.dashOffset) props.dashOffset = +(s.dashOffset * k).toFixed(4)
    }
  }
  if (s.evenOdd) props.windingRule = 'evenodd'
  if (n.opacity < 1) props.opacity = n.opacity
  if (!n.visible) props.visible = false
  if (n.name) props.name = n.name
  const p = new Path(props as never)
  if (keep) p.setTransform(M as never)
  return p
}

/** An image's natural size (data and web URLs only; null when it doesn't load). */
async function naturalSize(url: string): Promise<{ w: number; h: number } | null> {
  if (!/^(data:image\/|https?:)/i.test(url)) return null
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  try {
    await new Promise<void>((ok, fail) => ((img.onload = () => ok()), (img.onerror = () => fail(new Error('image')))))
  } catch {
    return null
  }
  return img.naturalWidth && img.naturalHeight ? { w: img.naturalWidth, h: img.naturalHeight } : null
}

/** An embedded image (a data or web URL) → a rectangle with an image fill (fitted as `preserveAspectRatio` says). */
async function imageItem(el: Element, M: G.Matrix): Promise<Path | null> {
  const href = hrefOf(el)
  const nat = await naturalSize(href)
  if (!nat) return null
  const num = (a: string) => parseFloat(el.getAttribute(a) ?? '0') || 0
  const w = num('width') || nat.w
  const h = num('height') || nat.h
  // Its own transform (Paper places a raster only once it has loaded).
  const m = G.multiply(M, matrixOf(el))
  const x = num('x')
  const y = num('y')
  const rect = [G.node(x, y), G.node(x + w, y), G.node(x + w, y + h), G.node(x, y + h)]
  // Turned or mirrored: it keeps its matrix (an image fill isn't turned with the points).
  const keep = Math.abs(m.b) > 1e-9 || Math.abs(m.c) > 1e-9 || m.a < 0 || m.d < 0
  const cs = [{ closed: true, nodes: rect }]
  const par = el.getAttribute('preserveAspectRatio') ?? ''
  const p = new Path({
    path: G.toPathData(keep ? cs : G.transform(cs, m)),
    fill: { type: 'image', url: href, mode: par.trim().startsWith('none') ? 'stretch' : 'fit', iw: nat.w, ih: nat.h },
    editable: true,
    editInner: 'ArtexNone',
    data: { vector: 1 },
  } as never)
  if (keep) p.setTransform(m as never)
  return p
}

/** A clip child as a vector mask: it hides what is outside it (a mask isn't drawn; its paths get a fill so their
 *  outline counts as an area). */
function asClip(u: IUI) {
  u.mask = 'path' as never
  const fillAll = (k: IUI) => {
    if (k.tag === 'Path' && !k.fill) k.fill = '#000000' as never
    k.children?.forEach(fillAll)
  }
  fillAll(u)
}

async function build(n: G.SvgNode, parent: G.Matrix, ctx: PaintCtx): Promise<IUI | null> {
  const M = G.multiply(parent, n.m)
  let out: IUI | null = null
  if (n.kind === 'path') out = pathItem(n, M, ctx)
  else if (n.kind === 'image') out = n.el ? await imageItem(n.el, parent) : null
  else if (n.kind === 'text') ctx.skipped.text++
  else if (n.kind === 'group') {
    const kids: IUI[] = []
    for (const c of n.children) {
      const u = await build(c, M, ctx)
      if (u) kids.push(u)
    }
    if (!kids.length || (kids.length === 1 && kids[0].mask)) return null
    const plain = n.opacity >= 1 && n.visible && !BLENDS.has(n.blend) && !n.clip && !n.name && !kids[0].mask
    // A group that adds nothing: its one item.
    if (plain && kids.length === 1) out = kids[0]
    else {
      const g = new Group({ data: { vector: 1 } })
      g.add(kids)
      if (n.opacity < 1) g.opacity = n.opacity
      if (!n.visible) g.visible = false
      if (BLENDS.has(n.blend)) g.blendMode = n.blend as never
      if (n.name) g.name = n.name
      out = g
    }
  }
  if (out && n.clip) asClip(out)
  const mask = n.el?.getAttribute(MASK_ATTR)
  if (out && mask) out.mask = (mask === 'alpha' ? true : 'grayscale') as never
  return out
}

const SVGNS = 'http://www.w3.org/2000/svg'
const XLINK = 'http://www.w3.org/1999/xlink'
const hrefOf = (e: Element) => e.getAttribute('href') ?? e.getAttributeNS(XLINK, 'href') ?? ''

/** Every `<use>` replaced by a copy of what it shows (in a `<g>` that carries its attributes and moves it to x, y; a
 *  symbol fitted into the use's width and height), so the copy inherits the use's styles as SVG says it should and
 *  Paper sees plain elements. Uses inside copies are expanded too (a few levels deep). */
function expandUses(svg: SVGSVGElement, find: (id: string) => Element | null) {
  for (let round = 0; round < 8; round++) {
    const uses = [...svg.querySelectorAll('use')]
    if (!uses.length) return
    for (const u of uses) {
      const ref = hrefOf(u).startsWith('#') ? find(hrefOf(u).slice(1)) : null
      const g = svg.ownerDocument.createElementNS(SVGNS, 'g')
      for (const a of [...u.attributes]) if (!['x', 'y', 'width', 'height', 'href', 'xlink:href', 'id'].includes(a.name)) g.setAttribute(a.name, a.value)
      const x = parseFloat(u.getAttribute('x') ?? '0') || 0
      const y = parseFloat(u.getAttribute('y') ?? '0') || 0
      const t = [g.getAttribute('transform') ?? '', x || y ? `translate(${x} ${y})` : ''].filter(Boolean).join(' ')
      if (t) g.setAttribute('transform', t)
      if (ref && ref !== u && !ref.contains(u)) {
        if (ref.localName === 'symbol') {
          const vb = (ref.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(parseFloat)
          const w = parseFloat(u.getAttribute('width') ?? '')
          const h = parseFloat(u.getAttribute('height') ?? '')
          const inner = svg.ownerDocument.createElementNS(SVGNS, 'g')
          if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0 && w > 0 && h > 0) {
            // preserveAspectRatio: none stretches; anything else is taken as the default (fit, centred).
            const none = (ref.getAttribute('preserveAspectRatio') ?? '').startsWith('none')
            const sx = w / vb[2]
            const sy = h / vb[3]
            const k = Math.min(sx, sy)
            inner.setAttribute('transform', none ? `scale(${sx} ${sy}) translate(${-vb[0]} ${-vb[1]})` : `translate(${(w - vb[2] * k) / 2} ${(h - vb[3] * k) / 2}) scale(${k}) translate(${-vb[0]} ${-vb[1]})`)
          }
          for (const c of [...ref.childNodes]) inner.appendChild(c.cloneNode(true))
          g.appendChild(inner)
        } else {
          const copy = ref.cloneNode(true) as Element
          copy.removeAttribute('id')
          g.appendChild(copy)
        }
      }
      u.replaceWith(g)
    }
  }
  svg.querySelectorAll('use').forEach((u) => u.remove())
}

/** A filter that turns brightness into alpha: one colour matrix whose only non-zero row is alpha from r, g and b
 *  (maybe followed by a composite with the source alpha). */
function isLuminanceFilter(f: Element | null): boolean {
  if (!f || f.localName !== 'filter') return false
  const prims = [...f.children]
  const cm = prims[0]
  if (!cm || cm.localName !== 'feColorMatrix' || (cm.getAttribute('type') ?? 'matrix') !== 'matrix') return false
  if (prims.slice(1).some((e) => e.localName !== 'feComposite')) return false
  const v = (cm.getAttribute('values') ?? '').trim().split(/[\s,]+/).map(parseFloat)
  if (v.length !== 20 || v.some((x) => !Number.isFinite(x))) return false
  const rgbRows = v.slice(0, 15).every((x) => x === 0)
  const [r, g, b, a] = v.slice(15, 19)
  return rgbRows && a === 0 && r > 0 && g > 0 && b > 0 && Math.abs(r + g + b - 1) < 0.02
}

const MASK_ATTR = 'data-artex-mask'

/** Every element with a `mask` → a `<g>` (taking the element's transform, the space the mask's content is in) holding a
 *  copy of the mask's content, marked, and then the element; build() makes the content a Leafer mask of the type the
 *  mask has (luminance, or alpha). Masks in object-bounding-box units are left out (counted). */
function expandMasks(svg: SVGSVGElement, find: (id: string) => Element | null, skipped: Skipped) {
  for (const el of [...svg.querySelectorAll('[mask]')]) {
    const v = el.getAttribute('mask') ?? ''
    el.removeAttribute('mask')
    const ref = /url\(\s*["']?#([^"')]+)/.exec(v)?.[1]
    const m = ref ? find(ref) : null
    if (!m || m.localName !== 'mask' || m.getAttribute('maskContentUnits') === 'objectBoundingBox') {
      skipped.mask++
      continue
    }
    const doc = svg.ownerDocument
    const g = doc.createElementNS(SVGNS, 'g')
    const t = el.getAttribute('transform')
    if (t) {
      g.setAttribute('transform', t)
      el.removeAttribute('transform')
    }
    const content = doc.createElementNS(SVGNS, 'g')
    let alpha = (m.getAttribute('mask-type') ?? (m as SVGElement).style?.maskType) === 'alpha'
    for (const c of [...m.childNodes]) content.appendChild(c.cloneNode(true))
    // An alpha mask whose content goes through a luminance-to-alpha colour matrix (as doc.ts writes Leafer's luminance
    // masks) is a luminance mask.
    const only = [...content.children]
    if (alpha && only.length === 1 && only[0].localName === 'g' && isLuminanceFilter(find(/url\(\s*["']?#([^"')]+)/.exec(only[0].getAttribute('filter') ?? '')?.[1] ?? ''))) {
      only[0].removeAttribute('filter')
      alpha = false
    }
    content.setAttribute(MASK_ATTR, alpha ? 'alpha' : 'luminance')
    el.replaceWith(g)
    g.append(content, el)
  }
}

/** Parse an SVG document and build its items. `scale` grows them (small icons are imported larger). */
export async function importSVG(text: string, scale = 1): Promise<Imported> {
  const xml = new DOMParser().parseFromString(text, 'image/svg+xml')
  const root = xml.documentElement as unknown as SVGSVGElement
  if (xml.querySelector('parsererror') || root?.localName !== 'svg') throw new Error('This file is not an SVG the importer can read')
  // In the page while it is read, so styles can be computed (out of sight).
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-100000px;top:0;width:0;height:0;overflow:hidden;pointer-events:none;color:#000'
  document.body.appendChild(host)
  const svg = document.importNode(root, true) as SVGSVGElement
  host.appendChild(svg)
  try {
    const { w, h } = artboardOf(svg)
    const ids = new Map<string, Element>()
    svg.querySelectorAll('[id]').forEach((e) => !ids.has(e.id) && ids.set(e.id, e))
    const find = (id: string) => ids.get(id) ?? null
    expandUses(svg, find)
    // A rect with only rx (or ry) rounds both ways (Paper takes the missing one as 0).
    svg.querySelectorAll('rect').forEach((r) => {
      const rx = r.getAttribute('rx')
      const ry = r.getAttribute('ry')
      if (rx && !ry) r.setAttribute('ry', rx)
      if (ry && !rx) r.setAttribute('rx', ry)
    })
    // Paint servers are read here, not by Paper (it can't do all of them): they wait in a sheet of their own, still
    // in the page so their stops' styles can be computed.
    const servers = document.createElementNS(SVGNS, 'svg')
    host.appendChild(servers)
    for (const e of [...svg.querySelectorAll('linearGradient, radialGradient, pattern')]) servers.appendChild(e)
    const skipped: Skipped = { text: 0, mask: 0, filter: 0, pattern: 0 }
    expandMasks(svg, find, skipped)
    // Filters on what is drawn (not inside definitions) are left out.
    skipped.filter = [...svg.querySelectorAll('[filter]')].filter((e) => !e.closest('defs, mask, clipPath, symbol, pattern, marker')).length
    const sizes = new Map<string, { w: number; h: number }>()
    await Promise.all(
      [...new Set([...servers.querySelectorAll('image')].map(hrefOf))].map(async (url) => {
        const size = await naturalSize(url)
        if (size) sizes.set(url, size)
      }),
    )
    const tree = G.importSVG(svg)
    const ctx: PaintCtx = { find, view: { w, h }, skipped, sizes }
    const top = tree ? await build(tree, { a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 }, ctx) : null
    // The root group's items on their own (the caller groups them as it needs).
    const bare = (g: IUI) => (g.opacity ?? 1) >= 1 && g.visible !== false && !BLENDS.has(String(g.blendMode)) && !g.name && !g.mask && !(g.children ?? []).some((c) => c.mask)
    const items = !top ? [] : top.tag === 'Group' && top.data?.vector && bare(top) ? [...(top.children ?? [])] : [top]
    return { items, w: w * scale, h: h * scale, skipped }
  } finally {
    host.remove()
  }
}

/** What an import left out, in words (empty when nothing). */
export function skippedNote(s: Skipped): string {
  const parts = [s.text && `${s.text} text`, s.mask && `${s.mask} mask`, s.filter && `${s.filter} filter`, s.pattern && `${s.pattern} pattern`].filter(Boolean)
  return parts.length ? `Imported without ${parts.join(', ')} element${parts.length > 1 || [s.text, s.mask, s.filter, s.pattern].some((x) => x > 1) ? 's' : ''} (not supported yet)` : ''
}
