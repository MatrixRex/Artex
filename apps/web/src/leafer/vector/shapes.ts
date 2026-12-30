/** Shapes and corners of vector paths (docs/leafer-migration.md, phase 2 step 3).
 *
 *  Every vector item is a Leafer Path; what it draws (`path`) is worked out from its source:
 *  - a live shape: `data.shape` (rectangle, ellipse with arc and inner ratio, polygon, star, line) in the path's own
 *    coordinates. Its panel edits the parameters; editing its points turns it into an ordinary path.
 *  - a path with rounded corners: `data.src` (the sharp path the point editor works on) and `data.radii` (a radius per
 *    point, contour by contour).
 *  - anything else: `path` is the source.
 *  `data.smooth` is the corner smoothing (0-1) for both. Lines and open paths take their caps from Leafer's
 *  strokeCap, startArrow and endArrow. All curve maths is in geometry.ts. */
import type { IUI, Path } from 'leafer-editor'
import * as G from './geometry'
import type { Contour, VNode } from './geometry'

export type ShapeKind = 'rect' | 'ellipse' | 'polygon' | 'star' | 'line'
export interface Shape {
  kind: ShapeKind
  /** The box (a line runs from x,y to x+w,y+h, so w and h may be negative). */
  x: number
  y: number
  w: number
  h: number
  /** Rectangle, polygon and star: the radius of every corner. */
  radius?: number
  /** Polygon: sides. Star: points. */
  count?: number
  /** Star: inner radius as a share of the outer one. Ellipse: the hole (donut), 0-1. */
  ratio?: number
  /** Ellipse: where the arc starts (degrees, clockwise from 3 o'clock) and how far it goes (360: the whole ellipse). */
  start?: number
  sweep?: number
}

export const SHAPE_DEFAULTS: Record<ShapeKind, Partial<Shape>> = {
  rect: { radius: 0 },
  ellipse: { start: 0, sweep: 360, ratio: 0 },
  polygon: { count: 3, radius: 0 },
  star: { count: 5, ratio: 0.38, radius: 0 },
  line: {},
}

export const shapeOf = (ui: IUI | null | undefined): Shape | null => (ui?.data?.shape as Shape | undefined) ?? null

/** A path's path data as a string (Leafer may hold it as numbers after a resize). */
export function pathString(p: Path): string {
  const d = p.path
  return typeof d === 'string' ? d : (p.getPathString() ?? '')
}

// -- shape outlines --------------------------------------------------------------------------------------------------

/** Points (unit coordinates) stretched to fill the box, corners carrying the radius. */
function fit(pts: G.Pt[], s: Shape): Contour {
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  const kx = s.w / (Math.max(...xs) - x0 || 1)
  const ky = s.h / (Math.max(...ys) - y0 || 1)
  return { closed: true, nodes: pts.map((p) => G.node(s.x + (p.x - x0) * kx, s.y + (p.y - y0) * ky, s.radius ? { r: s.radius } : {})) }
}

/** An arc of the unit circle from a0 to a1 (radians, either way round) as nodes: no handle in at the start or out
 *  at the end. */
function arcNodes(a0: number, a1: number, cx: number, cy: number, rx: number, ry: number): VNode[] {
  const span = a1 - a0
  const segs = Math.max(1, Math.ceil(Math.abs(span) / (Math.PI / 2) - 1e-9))
  const dt = span / segs
  const k = (4 / 3) * Math.tan(dt / 4)
  const out: VNode[] = []
  for (let i = 0; i <= segs; i++) {
    const a = a0 + i * dt
    const tx = -Math.sin(a) * k
    const ty = Math.cos(a) * k
    out.push(G.node(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, {
      ix: i ? -tx * rx : 0, iy: i ? -ty * ry : 0, ox: i < segs ? tx * rx : 0, oy: i < segs ? ty * ry : 0, mirror: i && i < segs ? 'all' : 'none',
    }))
  }
  return out
}

function ellipse(s: Shape): Contour[] {
  const rx = s.w / 2
  const ry = s.h / 2
  const cx = s.x + rx
  const cy = s.y + ry
  const ratio = Math.max(0, Math.min(0.999, s.ratio ?? 0))
  const sweep = Math.max(-360, Math.min(360, s.sweep ?? 360))
  const a0 = ((s.start ?? 0) * Math.PI) / 180
  const a1 = a0 + (sweep * Math.PI) / 180
  if (Math.abs(sweep) >= 360 - 1e-6) {
    const ring = (k: number, back: boolean): Contour => {
      const ns = arcNodes(back ? a0 + 2 * Math.PI : a0, back ? a0 : a0 + 2 * Math.PI, cx, cy, rx * k, ry * k)
      // The last node is the first again: give its incoming handle to the first and drop it.
      const last = ns.pop()!
      ns[0].ix = last.ix
      ns[0].iy = last.iy
      ns[0].mirror = 'all'
      return { closed: true, nodes: ns }
    }
    // The hole winds the other way, so it stays empty with the non-zero rule.
    return ratio > 0 ? [ring(1, false), ring(ratio, true)] : [ring(1, false)]
  }
  const outer = arcNodes(a0, a1, cx, cy, rx, ry)
  if (Math.abs(sweep) < 1e-6) return [{ closed: false, nodes: outer.slice(0, 1) }]
  const inner = ratio > 0 ? arcNodes(a1, a0, cx, cy, rx * ratio, ry * ratio) : [G.node(cx, cy)]
  return [{ closed: true, nodes: [...outer, ...inner] }]
}

/** A shape's outline (sharp corners, each with its radius). */
export function shapeContours(s: Shape): Contour[] {
  switch (s.kind) {
    case 'rect':
      return [fit([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], s)]
    case 'ellipse':
      return ellipse(s)
    case 'polygon': {
      const n = Math.max(3, Math.round(s.count ?? 3))
      return [fit(Array.from({ length: n }, (_, i) => polar(-Math.PI / 2 + (2 * Math.PI * i) / n, 1)), s)]
    }
    case 'star': {
      const n = Math.max(3, Math.round(s.count ?? 5))
      const inner = Math.max(0.01, Math.min(1, s.ratio ?? 0.38))
      return [fit(Array.from({ length: 2 * n }, (_, i) => polar(-Math.PI / 2 + (Math.PI * i) / n, i % 2 ? inner : 1)), s)]
    }
    case 'line':
      return [{ closed: false, nodes: [G.node(s.x, s.y), G.node(s.x + s.w, s.y + s.h)] }]
  }
}

const polar = (a: number, r: number): G.Pt => ({ x: Math.cos(a) * r, y: Math.sin(a) * r })

// -- sources ---------------------------------------------------------------------------------------------------------

/** What the point editor works on: the sharp outline, with each point's radius. */
export function sourceOf(p: Path): Contour[] {
  const s = shapeOf(p)
  if (s) return shapeContours(s)
  const src = p.data?.src as string | undefined
  if (!src) return G.parse(pathString(p))
  const cs = G.parse(src)
  const radii = (p.data?.radii as number[][] | undefined) ?? []
  cs.forEach((c, ci) => {
    const r = radii[ci]
    if (r?.length === c.nodes.length) c.nodes.forEach((n, i) => r[i] && (n.r = r[i]))
  })
  return cs
}

const drawn = (cs: Contour[], smooth: unknown) => G.toPathData(G.roundCorners(cs, Number(smooth) || 0))

/** Draw the path again from its shape or source (after a parameter changed). */
export function render(p: Path) {
  if (!shapeOf(p) && !p.data?.src) return
  p.path = drawn(sourceOf(p), p.data?.smooth)
}

/** New points for a path (the point editor's edits): it stops being a live shape, and keeps a source only while some
 *  point has a radius. */
export function setSource(p: Path, cs: Contour[]) {
  const { shape: _s, src: _src, radii: _r, ...data } = (p.data ?? {}) as Record<string, unknown>
  const round = cs.some((c) => c.nodes.some((n) => (n.r ?? 0) > 0))
  if (round) {
    data.src = G.toPathData(cs)
    data.radii = cs.map((c) => c.nodes.map((n) => +(n.r ?? 0).toFixed(3)))
  }
  p.data = data
  p.path = round ? drawn(cs, data.smooth) : G.toPathData(cs)
}

export function setShape(p: Path, patch: Partial<Shape>) {
  const s = shapeOf(p)
  if (!s) return
  p.data = { ...p.data, shape: { ...s, ...patch } }
  render(p)
}

export function setSmoothing(p: Path, smooth: number) {
  p.data = { ...p.data, smooth }
  render(p)
}

/** Corner radius of a path: the shape's, or the one all its points share (null when they differ). */
export function radiusOf(p: Path): number | null {
  const s = shapeOf(p)
  if (s) return s.kind === 'ellipse' || s.kind === 'line' ? null : (s.radius ?? 0)
  const rs = new Set(sourceOf(p).flatMap((c) => c.nodes.map((n) => n.r ?? 0)))
  return rs.size === 1 ? [...rs][0] : null
}

/** One radius for every corner. */
export function setRadius(p: Path, r: number) {
  const s = shapeOf(p)
  if (s) return setShape(p, { radius: r })
  const cs = sourceOf(p)
  for (const c of cs) for (const n of c.nodes) n.r = r
  setSource(p, cs)
}

/** Has corners or a shape the panel can show. */
export const hasCorners = (p: Path) => !!shapeOf(p) || !!p.data?.src

/** The board's resize tool scales `path` itself. A shape or rounded path then takes the new size into its parameters
 *  (corners keep their radius) and is drawn again. Returns true when it changed. */
export function refit(p: Path): boolean {
  if (!hasCorners(p)) return false
  const want = G.bounds(G.parse(drawn(sourceOf(p), p.data?.smooth)))
  const now = G.bounds(G.parse(pathString(p)))
  if (!want || !now) return false
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-3 * Math.max(1, Math.abs(a), Math.abs(b))
  if (same(want.x, now.x) && same(want.y, now.y) && same(want.width, now.width) && same(want.height, now.height)) return false
  const sx = want.width > 1e-9 ? now.width / want.width : 1
  const sy = want.height > 1e-9 ? now.height / want.height : 1
  const X = (x: number) => now.x + (x - want.x) * sx
  const Y = (y: number) => now.y + (y - want.y) * sy
  const s = shapeOf(p)
  if (s) {
    p.data = { ...p.data, shape: { ...s, x: X(s.x), y: Y(s.y), w: s.w * sx, h: s.h * sy } }
  } else {
    const cs = sourceOf(p)
    for (const c of cs)
      for (const n of c.nodes) {
        n.x = X(n.x)
        n.y = Y(n.y)
        n.ix *= sx
        n.iy *= sy
        n.ox *= sx
        n.oy *= sy
      }
    p.data = { ...p.data, src: G.toPathData(cs) }
  }
  render(p)
  return true
}

/** The outline as drawn (corners rounded), with no shape or source left: a plain path. */
export function bake(p: Path) {
  if (!hasCorners(p)) return
  const d = drawn(sourceOf(p), p.data?.smooth)
  const { shape: _s, src: _src, radii: _r, smooth: _m, ...data } = (p.data ?? {}) as Record<string, unknown>
  p.data = data
  p.path = d
}
