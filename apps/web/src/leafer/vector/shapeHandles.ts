/** On-canvas handles for a live shape's parameters, as in Figma: a rectangle's corner radius (a dot inside each corner),
 *  a polygon's or star's radius (inside the top point), sides or points (on the next outer point: drag it round the
 *  centre) and a star's ratio (on its first inner point), an ellipse's arc start and end (on the rim) and its hole.
 *  Everything is in the path's own coordinates; `k` is how many of them make one screen pixel. The overlay draws them
 *  (VectorOverlay.tsx: ShapeHandles) and turns a drag into a shape patch with dragTo(). */
import * as G from './geometry'
import { shapeContours, type Shape } from './shapes'

export type HandleKind = 'radius' | 'count' | 'ratio' | 'start' | 'end' | 'hole'
export interface ShapeHandle {
  kind: HandleKind
  /** A rectangle's corner (0 top left, clockwise). */
  corner?: number
  at: G.Pt
}

/** How far (screen px) a handle stays from a corner or the rim, clear of the resize handles. */
const INSET = 12
/** The hole handle's, from the centre, clear of the rotation origin. */
const HOLE_INSET = 24
/** Below this size (screen px) a shape shows no handles: they would cover it. */
const MIN_SIZE = 40

const sub = (a: G.Pt, b: G.Pt): G.Pt => ({ x: a.x - b.x, y: a.y - b.y })
const dot = (a: G.Pt, b: G.Pt) => a.x * b.x + a.y * b.y
const len = (a: G.Pt) => Math.hypot(a.x, a.y)
const unit = (a: G.Pt): G.Pt => {
  const l = len(a) || 1
  return { x: a.x / l, y: a.y / l }
}
const along = (p: G.Pt, d: G.Pt, t: number): G.Pt => ({ x: p.x + d.x * t, y: p.y + d.y * t })
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const deg = (r: number) => (r * 180) / Math.PI
/** An angle (degrees) brought within 180 of `near`. */
const wrapNear = (a: number, near: number) => a - 360 * Math.round((a - near) / 360)

const rectCorners = (s: Shape): G.Pt[] => [
  { x: s.x, y: s.y }, { x: s.x + s.w, y: s.y }, { x: s.x + s.w, y: s.y + s.h }, { x: s.x, y: s.y + s.h },
]

/** A polygon's or star's corner at node i: where it is, the way into the shape (halfway between its edges), the sine
 *  of half its angle and the largest radius it takes. */
function cornerAt(s: Shape, i: number) {
  const ns = shapeContours({ ...s, radius: 0 })[0].nodes
  const v = ns[i]
  const a = ns[(i + ns.length - 1) % ns.length]
  const b = ns[(i + 1) % ns.length]
  const u1 = unit(sub(a, v))
  const u2 = unit(sub(b, v))
  const half = Math.acos(clamp(dot(u1, u2), -1, 1)) / 2
  const sin = Math.max(1e-3, Math.sin(half))
  return { v, dir: unit({ x: u1.x + u2.x, y: u1.y + u2.y }), sin, max: (Math.min(len(sub(a, v)), len(sub(b, v))) / 2) * Math.tan(half) }
}

/** Where a polygon or star point (unit circle, as shapes.ts lays them out) lands in the box, and back. */
function unitMap(s: Shape) {
  const n = Math.max(3, Math.round(s.count ?? (s.kind === 'star' ? 5 : 3)))
  const inner = s.kind === 'star' ? clamp(s.ratio ?? 0.38, 0.01, 1) : 1
  const m = s.kind === 'star' ? 2 * n : n
  const step = s.kind === 'star' ? Math.PI / n : (2 * Math.PI) / n
  const pts = Array.from({ length: m }, (_, i) => {
    const r = s.kind === 'star' && i % 2 ? inner : 1
    const a = -Math.PI / 2 + step * i
    return { x: Math.cos(a) * r, y: Math.sin(a) * r }
  })
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  const kx = s.w / (Math.max(...xs) - x0 || 1)
  const ky = s.h / (Math.max(...ys) - y0 || 1)
  return {
    n,
    toLocal: (u: G.Pt): G.Pt => ({ x: s.x + (u.x - x0) * kx, y: s.y + (u.y - y0) * ky }),
    toUnit: (p: G.Pt): G.Pt => ({ x: x0 + (p.x - s.x) / (kx || 1), y: y0 + (p.y - s.y) / (ky || 1) }),
  }
}

/** Where a handle for value v sits (its distance in), clear of the corner while v is small: halfway between the inset
 *  and 2 × inset it catches up with v. unplace() is the value for a handle dragged to distance d, so the handle stays
 *  under the pointer (0 while it is within the inset). */
const place = (v: number, inset: number) => (v < 2 * inset ? inset + v / 2 : v)
const unplace = (d: number, inset: number) => (d <= inset ? 0 : d < 2 * inset ? 2 * (d - inset) : d)

/** A point pulled `d` towards c (but not past it). */
const towards = (p: G.Pt, c: G.Pt, d: number) => along(p, unit(sub(c, p)), Math.min(d, len(sub(c, p))))

function ellipseParts(s: Shape) {
  const rx = s.w / 2
  const ry = s.h / 2
  return { rx, ry, c: { x: s.x + rx, y: s.y + ry }, start: s.start ?? 0, sweep: s.sweep ?? 360, ratio: s.ratio ?? 0 }
}
const rim = (e: ReturnType<typeof ellipseParts>, a: number, k = 1): G.Pt => ({
  x: e.c.x + Math.cos((a * Math.PI) / 180) * e.rx * k,
  y: e.c.y + Math.sin((a * Math.PI) / 180) * e.ry * k,
})
/** The ellipse angle (degrees) of a point, as shapes.ts measures it. */
const angleOf = (e: ReturnType<typeof ellipseParts>, p: G.Pt) => deg(Math.atan2((p.y - e.c.y) / (e.ry || 1), (p.x - e.c.x) / (e.rx || 1)))

/** The handles to show. */
export function handlesOf(s: Shape, k: number): ShapeHandle[] {
  if (Math.min(Math.abs(s.w), Math.abs(s.h)) / k < MIN_SIZE || s.kind === 'line') return []
  const inset = INSET * k
  const center = { x: s.x + s.w / 2, y: s.y + s.h / 2 }
  switch (s.kind) {
    case 'rect': {
      const max = Math.min(Math.abs(s.w), Math.abs(s.h)) / 2
      const d = Math.min(place(s.radius ?? 0, inset), max)
      return rectCorners(s).map((c, corner) => ({ kind: 'radius', corner, at: { x: c.x + Math.sign(center.x - c.x) * d, y: c.y + Math.sign(center.y - c.y) * d } }))
    }
    case 'polygon':
    case 'star': {
      const top = cornerAt(s, 0)
      const out: ShapeHandle[] = [{ kind: 'radius', at: along(top.v, top.dir, place((s.radius ?? 0) / top.sin, inset)) }]
      const ns = shapeContours({ ...s, radius: 0 })[0].nodes
      out.push({ kind: 'count', at: towards(ns[s.kind === 'star' ? 2 : 1], center, inset) })
      if (s.kind === 'star') out.push({ kind: 'ratio', at: ns[1] })
      return out
    }
    case 'ellipse': {
      const e = ellipseParts(s)
      const pull = 1 - inset / (Math.min(Math.abs(e.rx), Math.abs(e.ry)) || 1)
      const full = Math.abs(e.sweep) >= 360 - 1e-6
      const holeAt = place(e.ratio, (HOLE_INSET * k) / (Math.min(Math.abs(e.rx), Math.abs(e.ry)) || 1))
      const out: ShapeHandle[] = [{ kind: 'end', at: rim(e, e.start + e.sweep, pull) }]
      if (!full) out.push({ kind: 'start', at: rim(e, e.start, pull) })
      out.push({ kind: 'hole', at: rim(e, e.start + (full ? 180 : e.sweep / 2), holeAt) })
      return out
    }
  }
  return []
}

/** The shape after dragging handle h from q0 to q. `start` is the shape when the drag began (sizes follow the drag
 *  from there), `now` the shape as it is (angles follow the pointer on from there, so a sweep can pass 180 and 360).
 *  snap (Shift): angles in 15° steps, ratios in 5% steps. */
export function dragTo(h: ShapeHandle, start: Shape, now: Shape, q0: G.Pt, q: G.Pt, k: number, snap: boolean): Partial<Shape> {
  const inset = INSET * k
  const step = (v: number, by: number) => (snap ? Math.round(v / by) * by : v)
  if (h.kind === 'radius' && start.kind === 'rect') {
    const c = rectCorners(start)[h.corner ?? 0]
    const center = { x: start.x + start.w / 2, y: start.y + start.h / 2 }
    const sx = Math.sign(center.x - c.x)
    const sy = Math.sign(center.y - c.y)
    const proj = (p: G.Pt) => ((p.x - c.x) * sx + (p.y - c.y) * sy) / 2
    const max = Math.min(Math.abs(start.w), Math.abs(start.h)) / 2
    // Where the press was, from the handle's centre, stays put.
    const d = proj(q) - (proj(q0) - Math.min(place(start.radius ?? 0, inset), max))
    return { radius: Math.round(clamp(unplace(d, inset), 0, max)) }
  }
  if (h.kind === 'radius') {
    const top = cornerAt(start, 0)
    const proj = (p: G.Pt) => dot(sub(p, top.v), top.dir)
    const d = proj(q) - (proj(q0) - place((start.radius ?? 0) / top.sin, inset))
    return { radius: Math.round(clamp(unplace(d, inset) * top.sin, 0, top.max)) }
  }
  if (h.kind === 'count') {
    const u = unitMap(now).toUnit(q)
    // Clockwise from the top: the next point of an n-sided shape is 360/n round.
    let a = Math.atan2(u.y, u.x) + Math.PI / 2
    if (a <= 0) a += 2 * Math.PI
    return { count: clamp(Math.round((2 * Math.PI) / a), 3, 60) }
  }
  if (h.kind === 'ratio') {
    const m = unitMap(now)
    const dir = { x: Math.cos(-Math.PI / 2 + Math.PI / m.n), y: Math.sin(-Math.PI / 2 + Math.PI / m.n) }
    return { ratio: clamp(step(dot(m.toUnit(q), dir), 0.05), 0.01, 1) }
  }
  const e = ellipseParts(now)
  if (h.kind === 'hole') {
    const e0 = ellipseParts(start)
    const n = (p: G.Pt) => Math.hypot((p.x - e0.c.x) / (e0.rx || 1), (p.y - e0.c.y) / (e0.ry || 1))
    const i = (HOLE_INSET * k) / (Math.min(Math.abs(e0.rx), Math.abs(e0.ry)) || 1)
    return { ratio: clamp(step(unplace(n(q) - (n(q0) - place(e0.ratio, i)), i), 0.05), 0, 0.99) }
  }
  const a = angleOf(e, q)
  if (h.kind === 'end') {
    // A whole ellipse opens either way: clockwise from the start to the pointer. After that the sweep follows on.
    let end = Math.abs(e.sweep) >= 360 - 1e-6 ? e.start + (((a - e.start) % 360) + 360) % 360 : wrapNear(a, e.start + e.sweep)
    if (snap) end = Math.round(end / 15) * 15
    return { sweep: clamp(end - e.start, -360, 360) }
  }
  // Start: the end stays where it is.
  const end = e.start + e.sweep
  let s = wrapNear(a, e.start)
  if (snap) s = Math.round(s / 15) * 15
  return { start: s, sweep: clamp(end - s, -360, 360) }
}

/** What the handle's value reads while it is dragged. */
export function readout(h: ShapeHandle, s: Shape): string {
  switch (h.kind) {
    case 'radius':
      return `Radius ${Math.round(s.radius ?? 0)}`
    case 'count':
      return `${s.kind === 'star' ? 'Points' : 'Sides'} ${Math.round(s.count ?? 0)}`
    case 'ratio':
    case 'hole':
      return `Ratio ${Math.round((s.ratio ?? 0) * 100)}%`
    case 'start':
      return `Start ${Math.round(s.start ?? 0)}°`
    case 'end':
      return `Sweep ${Math.round(s.sweep ?? 360)}°`
  }
}

/** What the handle does, for its tooltip. */
export const HANDLE_TITLES: Record<HandleKind, string> = {
  radius: 'Corner radius: drag',
  count: 'Drag round the centre to add or remove points',
  ratio: 'Inner radius: drag',
  start: 'Arc start: drag (Shift: 15° steps)',
  end: 'Arc end: drag to open the ellipse (Shift: 15° steps)',
  hole: 'Hole: drag out from the centre to make a donut',
}
