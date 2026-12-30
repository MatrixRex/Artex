/** Vector geometry: the path model the editors work on, and every operation that needs real curve maths. This is the
 *  only file that uses Paper.js (docs/leafer-migration.md, phase 2), so an engine can be swapped or added for one
 *  operation without touching the tools.
 *
 *  A path is a list of contours; a contour is a list of nodes, open or closed. A node has a position and two handles
 *  stored relative to it (0,0 = no handle). How a node's handles move together (its mirror mode) is not saved: it is
 *  read back from the handles when a path is parsed, as Figma does. A node may also carry a corner radius (`r`), which
 *  roundCorners() turns into curves for drawing; the editors keep working on the sharp corner. */
import paper from 'paper'

// A size rather than a canvas element, so the module also loads in Node (scripts/geometry-bench).
paper.setup(new paper.Size(1, 1))

export interface Pt {
  x: number
  y: number
}
/** none: handles move freely; angle: they stay in line; all: in line and the same length. */
export type Mirror = 'none' | 'angle' | 'all'
export interface VNode {
  x: number
  y: number
  /** Handle in (towards the previous node), relative. */
  ix: number
  iy: number
  /** Handle out (towards the next node), relative. */
  ox: number
  oy: number
  mirror: Mirror
  /** Corner radius (0 or missing: a sharp corner). */
  r?: number
}
export interface Contour {
  nodes: VNode[]
  closed: boolean
}
export type BoolOp = 'unite' | 'subtract' | 'intersect' | 'exclude'

export const node = (x: number, y: number, h: Partial<VNode> = {}): VNode => ({ x, y, ix: 0, iy: 0, ox: 0, oy: 0, mirror: 'none', ...h })
export const hasIn = (n: VNode) => n.ix !== 0 || n.iy !== 0
export const hasOut = (n: VNode) => n.ox !== 0 || n.oy !== 0
export const clone = (cs: Contour[]): Contour[] => cs.map((c) => ({ closed: c.closed, nodes: c.nodes.map((n) => ({ ...n })) }))

/** The mirror mode a node's handles show. */
function mirrorOf(n: VNode): Mirror {
  if (!hasIn(n) || !hasOut(n)) return 'none'
  const li = Math.hypot(n.ix, n.iy)
  const lo = Math.hypot(n.ox, n.oy)
  const cross = (n.ix * n.oy - n.iy * n.ox) / (li * lo)
  const dot = (n.ix * n.ox + n.iy * n.oy) / (li * lo)
  if (Math.abs(cross) > 0.01 || dot > -0.99) return 'none'
  return Math.abs(li - lo) < 0.01 * Math.max(li, lo) ? 'all' : 'angle'
}

function fromPaper(path: paper.Path): Contour {
  return {
    closed: path.closed,
    nodes: path.segments.map((s) => {
      const n = node(s.point.x, s.point.y, { ix: s.handleIn.x, iy: s.handleIn.y, ox: s.handleOut.x, oy: s.handleOut.y })
      n.mirror = mirrorOf(n)
      return n
    }),
  }
}

function toPaper(c: Contour): paper.Path {
  return new paper.Path({
    segments: c.nodes.map((n) => new paper.Segment(new paper.Point(n.x, n.y), new paper.Point(n.ix, n.iy), new paper.Point(n.ox, n.oy))),
    closed: c.closed,
    insert: false,
  })
}

function paths(item: paper.Item): paper.Path[] {
  if (item instanceof paper.Path) return [item]
  return (item.children ?? []).flatMap(paths)
}

/** SVG path data → contours. */
export function parse(d: string): Contour[] {
  if (!d.trim()) return []
  const item = new paper.CompoundPath({ pathData: d, insert: false })
  return paths(item).filter((p) => p.segments.length).map(fromPaper)
}

const f = (v: number) => +v.toFixed(3)

/** Contours → SVG path data (absolute M, L, C and Z). */
export function toPathData(cs: Contour[]): string {
  const out: string[] = []
  for (const c of cs) {
    const ns = c.nodes
    if (!ns.length) continue
    out.push(`M${f(ns[0].x)} ${f(ns[0].y)}`)
    const seg = (a: VNode, b: VNode) =>
      hasOut(a) || hasIn(b) ? `C${f(a.x + a.ox)} ${f(a.y + a.oy)} ${f(b.x + b.ix)} ${f(b.y + b.iy)} ${f(b.x)} ${f(b.y)}` : `L${f(b.x)} ${f(b.y)}`
    for (let i = 1; i < ns.length; i++) out.push(seg(ns[i - 1], ns[i]))
    if (c.closed) {
      // (A one-node loop is that one curve.)
      if (hasOut(ns[ns.length - 1]) || hasIn(ns[0])) out.push(seg(ns[ns.length - 1], ns[0]))
      out.push('Z')
    }
  }
  return out.join(' ')
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Bounds of the curves (not the handles). */
export function bounds(cs: Contour[]): Rect | null {
  let r: paper.Rectangle | null = null
  for (const c of cs) {
    if (!c.nodes.length) continue
    const b = c.nodes.length === 1 ? new paper.Rectangle(c.nodes[0].x, c.nodes[0].y, 0, 0) : toPaper(c).bounds
    r = r ? r.unite(b) : b
  }
  return r && { x: r.x, y: r.y, width: r.width, height: r.height }
}

export interface Hit {
  contour: number
  /** The curve from node `curve` to the next one. */
  curve: number
  /** Curve time (0-1). */
  t: number
  point: Pt
  dist: number
}

/** The nearest point on the outline to `p`. */
export function nearest(cs: Contour[], p: Pt): Hit | null {
  let best: Hit | null = null
  const pt = new paper.Point(p.x, p.y)
  cs.forEach((c, ci) => {
    if (c.nodes.length < 2) return
    const loc = toPaper(c).getNearestLocation(pt)
    if (!loc) return
    const dist = loc.point.getDistance(pt)
    if (!best || dist < best.dist) best = { contour: ci, curve: loc.curve.index, t: loc.time, point: { x: loc.point.x, y: loc.point.y }, dist }
  })
  return best
}

/** The point at time `t` on a curve. */
export function pointOn(cs: Contour[], contour: number, curve: number, t: number): Pt {
  const loc = toPaper(cs[contour]).curves[curve].getLocationAtTime(t)
  return { x: loc.point.x, y: loc.point.y }
}

/** A new node on a curve at time `t`, keeping the shape. Returns the new node's index. */
export function insertNode(c: Contour, curve: number, t: number): number {
  const p = toPaper(c)
  p.curves[curve].divideAtTime(t)
  const old = c.nodes
  c.nodes = fromPaper(p).nodes
  // Corner radii stay with their points (the new one has none).
  c.nodes.forEach((n, i) => {
    const r = i <= curve ? old[i]?.r : i > curve + 1 ? old[i - 1]?.r : 0
    if (r) n.r = r
  })
  return curve + 1
}

/** Bend a curve: drag the point at time `t` to `to`, moving the curve's two inner handles (Figma's bend on a segment). */
export function bendCurve(c: Contour, curve: number, t: number, to: Pt) {
  const a = c.nodes[curve]
  const b = c.nodes[(curve + 1) % c.nodes.length]
  const p0 = { x: a.x, y: a.y }
  const p3 = { x: b.x, y: b.y }
  const p1 = { x: a.x + a.ox, y: a.y + a.oy }
  const p2 = { x: b.x + b.ix, y: b.y + b.iy }
  const u = 1 - t
  const at = (k: 'x' | 'y') => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]
  // Spread the move over both handles in proportion to their weight at t (the least change that hits the target).
  const w1 = 3 * u * u * t
  const w2 = 3 * u * t * t
  const ww = w1 * w1 + w2 * w2 || 1
  const dx = to.x - at('x')
  const dy = to.y - at('y')
  a.ox += (dx * w1) / ww
  a.oy += (dy * w1) / ww
  b.ix += (dx * w2) / ww
  b.iy += (dy * w2) / ww
  a.mirror = mirrorOf(a) === 'none' ? 'none' : a.mirror
  b.mirror = mirrorOf(b) === 'none' ? 'none' : b.mirror
}

/** A freehand stroke (inner coordinates) as a smooth contour: fewer nodes, curves fitted through the points. */
export function fitFreehand(points: Pt[], tolerance: number): Contour {
  const p = new paper.Path({ segments: points.map((q) => new paper.Point(q.x, q.y)), insert: false })
  if (points.length > 2) p.simplify(tolerance)
  const c = fromPaper(p)
  // Smooth joins keep their handles in line when edited later.
  for (const n of c.nodes) if (mirrorOf(n) === 'none' && hasIn(n) && hasOut(n)) n.mirror = 'angle'
  return c
}

// -- transforms --------------------------------------------------------------------------------------------------

export interface Matrix {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}
export const isIdentity = (m: Matrix) => m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0

/** m1 · m2 (m2 applied first). */
export function multiply(m1: Matrix, m2: Matrix): Matrix {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  }
}

/** Contours moved by a matrix (points and handles). */
export function transform(cs: Contour[], m: Matrix): Contour[] {
  const out = clone(cs)
  for (const c of out)
    for (const n of c.nodes) {
      const { x, y, ix, iy, ox, oy } = n
      n.x = m.a * x + m.c * y + m.e
      n.y = m.b * x + m.d * y + m.f
      n.ix = m.a * ix + m.c * iy
      n.iy = m.b * ix + m.d * iy
      n.ox = m.a * ox + m.c * oy
      n.oy = m.b * ox + m.d * oy
    }
  return out
}

export function invert(m: Matrix): Matrix {
  const det = m.a * m.d - m.b * m.c || 1e-12
  return { a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det, e: (m.c * m.f - m.d * m.e) / det, f: (m.b * m.e - m.a * m.f) / det }
}

export function transformPath(d: string, m: Matrix): string {
  return isIdentity(m) ? d : toPathData(transform(parse(d), m))
}

// -- corners (phase 2 step 3) --------------------------------------------------------------------------------------

const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y })
const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y })
const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k })
const cross = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x
const len = (a: Pt) => Math.hypot(a.x, a.y)
const rot = (a: Pt, ang: number): Pt => ({ x: a.x * Math.cos(ang) - a.y * Math.sin(ang), y: a.x * Math.sin(ang) + a.y * Math.cos(ang) })

/** The contours as drawn: every corner with a radius (`r`) between two straight segments becomes a curve. With
 *  `smoothing` (0-1, Figma's corner smoothing) the curve starts further out along the edges and eases into a shorter
 *  arc, so there is no jump in curvature where an edge ends. A radius too big for its edges shrinks (smoothing gives
 *  way first); an edge between two rounded corners gives each of them half. */
export function roundCorners(cs: Contour[], smoothing = 0): Contour[] {
  const xi = Math.max(0, Math.min(1, smoothing || 0))
  return cs.map((c) => roundContour(c, xi))
}

function roundContour(c: Contour, xi: number): Contour {
  const ns = c.nodes
  const n = ns.length
  const strip = (k: VNode): VNode => {
    const { r: _r, ...rest } = k
    return rest
  }
  if (n < 3 || !ns.some((k) => (k.r ?? 0) > 0)) return { closed: c.closed, nodes: ns.map(strip) }
  const at = (i: number) => ns[(i + n) % n]
  const rounds = (i: number) => {
    const k = at(i)
    if (!((k.r ?? 0) > 0) || (!c.closed && (i <= 0 || i >= n - 1))) return false
    return !hasIn(k) && !hasOut(k) && !hasOut(at(i - 1)) && !hasIn(at(i + 1)) && len(sub(k, at(i - 1))) > 1e-9 && len(sub(at(i + 1), k)) > 1e-9
  }
  const out: VNode[] = []
  for (let i = 0; i < n; i++) {
    const p = strip(ns[i])
    if (!rounds(i)) {
      out.push(p)
      continue
    }
    const a = at(i - 1)
    const b = at(i + 1)
    const lin = len(sub(p, a))
    const lout = len(sub(b, p))
    const u = mul(sub(p, a), 1 / lin)
    const v = mul(sub(b, p), 1 / lout)
    const phi = Math.acos(Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y)))
    if (phi < 1e-4 || phi > Math.PI - 1e-4) {
      out.push(p)
      continue
    }
    const maxD = Math.min(lin * (rounds(i - 1) ? 0.5 : 1), lout * (rounds(i + 1) ? 0.5 : 1))
    const t = Math.tan(phi / 2)
    let r = ns[i].r!
    let d = r * t
    let s = xi
    if (d > maxD) (d = maxD), (r = d / t), (s = 0)
    else if (d * (1 + s) > maxD) s = maxD / d - 1
    const sign = cross(u, v) > 0 ? 1 : -1
    const w = mul(sub(v, u), 1 / len(sub(v, u)))
    const C = add(p, mul(w, r / Math.cos(phi / 2)))
    const T1 = sub(p, mul(u, d))
    const around = (ang: number) => add(C, rot(sub(T1, C), sign * ang))
    const tangent = (ang: number) => rot(u, sign * ang)
    // The arc keeps (1 - s) of the turn; the easing curves at each end take the rest.
    const alpha = (phi * s) / 2
    const beta = phi - 2 * alpha
    const segs = beta < 1e-6 ? 0 : Math.max(1, Math.ceil(beta / (Math.PI / 2) - 1e-9))
    const dt = segs ? beta / segs : 0
    const h = segs ? (4 / 3) * Math.tan(dt / 4) * r : 0
    const arc: VNode[] = []
    for (let k = 0; k <= segs; k++) {
      const q = around(alpha + k * dt)
      const tq = tangent(alpha + k * dt)
      arc.push(node(q.x, q.y, { ix: -tq.x * h, iy: -tq.y * h, ox: tq.x * h, oy: tq.y * h, mirror: 'all' }))
    }
    const first = arc[0]
    const last = arc[arc.length - 1]
    first.mirror = last.mirror = 'none'
    if (s > 0) {
      const P = d * (1 + s)
      const A = { x: first.x, y: first.y }
      const tA = tangent(alpha)
      const B = { x: last.x, y: last.y }
      const tB = tangent(phi - alpha)
      // Ease in: from E on the edge (no curvature there) to A on the arc; its second handle sits where the edge meets
      // A's tangent, the first two thirds of the way to it (Figma's proportions).
      const E = sub(p, mul(u, P))
      const c2 = sub(A, mul(tA, cross(u, sub(A, p)) / cross(u, tA)))
      const c1 = add(E, mul(sub(c2, E), 2 / 3))
      first.ix = c2.x - A.x
      first.iy = c2.y - A.y
      const E2 = add(p, mul(v, P))
      const d2 = add(B, mul(tB, -cross(v, sub(B, p)) / cross(v, tB)))
      const e1 = add(E2, mul(sub(d2, E2), 2 / 3))
      last.ox = d2.x - B.x
      last.oy = d2.y - B.y
      out.push(node(E.x, E.y, { ox: c1.x - E.x, oy: c1.y - E.y }), ...arc, node(E2.x, E2.y, { ix: e1.x - E2.x, iy: e1.y - E2.y }))
    } else {
      first.ix = first.iy = 0
      last.ox = last.oy = 0
      out.push(...arc)
    }
  }
  return { closed: c.closed, nodes: out }
}

// -- booleans (phase 2 step 4; tested in scripts/geometry-bench) ---------------------------------------------------

/** A path ready for a boolean: open parts are closed (as Figma does), even-odd paths become non-zero ones, and
 *  overlapping parts are merged first (the two Paper.js bugs the bench found). */
function prepared(d: string, evenOdd: boolean): paper.PathItem {
  let item: paper.PathItem = new paper.CompoundPath({ pathData: d, insert: false, fillRule: evenOdd ? 'evenodd' : 'nonzero' })
  for (const p of paths(item)) p.closed = true
  if (evenOdd) {
    // resolveCrossings and reorient exist at runtime but not in Paper's types.
    item = (item as unknown as { resolveCrossings(): { reorient(nonZero: boolean, clockwise: boolean): paper.PathItem } }).resolveCrossings().reorient(false, true)
    item.fillRule = 'nonzero'
  }
  const parts = paths(item)
  // Merging is exact only when every part winds the same way (no holes): then the shape is the union of its parts.
  if (parts.length < 2 || parts.some((p) => p.clockwise !== parts[0].clockwise)) return item
  let acc: paper.PathItem = parts[0]
  for (const p of parts.slice(1)) acc = acc.unite(p, { insert: false })
  return acc
}

/** a op b, as SVG path data. */
export function boolean(a: string, b: string, op: BoolOp, evenOdd = false): string {
  return prepared(a, evenOdd)[op](prepared(b, evenOdd), { insert: false }).pathData
}

/** A boolean over several shapes, bottom first: unite or intersect them all, subtract the others from the first, or
 *  exclude one after another (Figma's order). */
export function booleanAll(shapes: { d: string; evenOdd?: boolean }[], op: BoolOp): string {
  const list = shapes.filter((s) => s.d.trim())
  if (!list.length) return ''
  let acc = prepared(list[0].d, !!list[0].evenOdd)
  for (const s of list.slice(1)) acc = acc[op](prepared(s.d, !!s.evenOdd), { insert: false })
  return acc.pathData
}

// Signed (CompoundPath has it too; Paper's types only give it to Path).
const areaOfItem = (it: paper.PathItem) => (it as unknown as { area: number }).area

/** The area a closed shape fills (open parts closed). */
export function areaOf(d: string, evenOdd = false): number {
  return d.trim() ? Math.abs(areaOfItem(prepared(d, evenOdd))) : 0
}

// -- regions (phase 2 step 5; tested in scripts/geometry-bench/regions.ts) -----------------------------------------
//
// Paper.js divide splits one shape by another (their intersection and difference): it can't see areas closed off by
// open paths, treats a path that crosses itself as one area, and returns every piece in one compound path. So the
// region tools use the arrangement of the outlines instead: every curve is cut where it meets another (Paper.js
// intersections), loose ends are dropped, and the closed areas are traced from the pieces (at each vertex the
// sharpest turn). An area with other outlines inside it that don't touch it gets them as holes.

/** A shape the region tools look at. A filled shape's inside counts, and an open part of it is closed by a straight
 *  line (as it is filled). */
export interface RegionSource {
  d: string
  evenOdd?: boolean
  filled?: boolean
}

/** A closed area between the sources' outlines (no outline runs through it). */
export interface Region {
  d: string
  /** Unsigned. */
  area: number
  /** A point inside it. */
  inside: Pt
  /** Sources whose fill covers it. */
  covered: number[]
  /** Sources whose outline bounds it. */
  edges: number[]
}

/** A cubic as its control points: x0 y0 x1 y1 x2 y2 x3 y3 (a straight one has its handles on its ends). */
type Cubic = number[]
// Curve maths Paper.js has but doesn't type.
const Bez = paper.Curve as unknown as {
  getPart(v: Cubic, from: number, to: number): Cubic
  getPoint(v: Cubic, t: number): paper.Point
  getArea(v: Cubic): number
}
const cubicsOf = (p: paper.Path): Cubic[] =>
  p.curves.map((c) => {
    const a = c.point1
    const b = c.point2
    return [a.x, a.y, a.x + c.handle1.x, a.y + c.handle1.y, b.x + c.handle2.x, b.y + c.handle2.y, b.x, b.y]
  })
const reversed = (v: Cubic): Cubic => [v[6], v[7], v[4], v[5], v[2], v[3], v[0], v[1]]
const hull = (v: Cubic) => Math.hypot(v[2] - v[0], v[3] - v[1]) + Math.hypot(v[4] - v[2], v[5] - v[3]) + Math.hypot(v[6] - v[4], v[7] - v[5])
const curveOf = (v: Cubic) =>
  new paper.Curve(new paper.Point(v[0], v[1]), new paper.Point(v[2] - v[0], v[3] - v[1]), new paper.Point(v[4] - v[6], v[5] - v[7]), new paper.Point(v[6], v[7]))

/** Cubics joined end to end → a path. */
function pathOfCubics(vs: Cubic[], closed: boolean): paper.Path {
  const P = (x: number, y: number) => new paper.Point(x, y)
  // A piece of a straight line stays one (no handles).
  vs = vs.map((v) => (straight(v) ? [v[0], v[1], v[0], v[1], v[6], v[7], v[6], v[7]] : v))
  const segs = vs.map((v, i) => {
    const prev = i > 0 ? vs[i - 1] : closed ? vs[vs.length - 1] : null
    return new paper.Segment(P(v[0], v[1]), prev ? P(prev[4] - v[0], prev[5] - v[1]) : P(0, 0), P(v[2] - v[0], v[3] - v[1]))
  })
  const last = vs[vs.length - 1]
  if (!closed && last) segs.push(new paper.Segment(P(last[6], last[7]), P(last[4] - last[6], last[5] - last[7]), P(0, 0)))
  return new paper.Path({ segments: segs, closed, insert: false })
}

/** Handles on the line between the ends (Paper.js's own test trips on rounding). */
function straight(v: Cubic) {
  const dx = v[6] - v[0]
  const dy = v[7] - v[1]
  const l2 = dx * dx + dy * dy
  if (l2 < 1e-18) return false
  const eps = 1e-9 * Math.max(1, Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[6]), Math.abs(v[7]))
  for (const k of [2, 4]) {
    const qx = v[k] - v[0]
    const qy = v[k + 1] - v[1]
    const s = (qx * dx + qy * dy) / l2
    if (Math.abs(qx * dy - qy * dx) / Math.sqrt(l2) > eps || s < -1e-9 || s > 1 + 1e-9) return false
  }
  return true
}

const contourOf = (vs: Cubic[]): Contour => fromPaper(pathOfCubics(vs, false))

interface Cut {
  /** Curve index. */
  index: number
  time: number
}
const cutsOf = (locs: paper.CurveLocation[]): Cut[] => locs.map((l) => ({ index: l.index, time: l.time }))

/** A contour's curves cut at some places: the pieces in order (on a closed contour, the piece through its start point
 *  is one piece). Null when there is no cut. */
function cutCubics(p: paper.Path, cuts: Cut[]): Cubic[][] | null {
  const vs = cubicsOf(p)
  const n = vs.length
  // Cuts at a node (where curve k starts), and inside curves.
  const atNode = new Set<number>()
  const inner = vs.map(() => [] as number[])
  for (const c of cuts) {
    if (c.time <= 1e-9) atNode.add(c.index)
    else if (c.time >= 1 - 1e-9) atNode.add(c.index + 1)
    else inner[c.index]?.push(c.time)
  }
  if (p.closed && atNode.has(n)) atNode.add(0)
  const pieces: Cubic[][] = []
  let cur: Cubic[] = []
  let count = 0
  const cut = () => {
    count++
    if (cur.length) pieces.push(cur)
    cur = []
  }
  vs.forEach((v, i) => {
    if (atNode.has(i) && (p.closed || i > 0)) cut()
    let t0 = 0
    for (const t of inner[i].sort((a, b) => a - b)) {
      if (t - t0 < 1e-9) continue
      cur.push(Bez.getPart(v, t0, t))
      cut()
      t0 = t
    }
    cur.push(t0 > 0 ? Bez.getPart(v, t0, 1) : v)
  })
  if (cur.length) pieces.push(cur)
  if (!count) return null
  if (p.closed && !atNode.has(0) && pieces.length > 1) pieces[0] = [...pieces.pop()!, ...pieces[0]]
  return pieces.filter((pc) => pc.reduce((s, v) => s + hull(v), 0) > 1e-9)
}

/** The sources' contours as Paper paths (filled open ones closed by a straight line). */
function sourcePaths(srcs: RegionSource[]) {
  const out: { p: paper.Path; src: number }[] = []
  srcs.forEach((s, src) => {
    for (const c of parse(s.d)) {
      const p = toPaper(c)
      if (!p.closed && s.filled && p.segments.length > 1) {
        p.firstSegment.handleIn = new paper.Point(0, 0)
        p.lastSegment.handleOut = new paper.Point(0, 0)
        p.closed = true
      }
      if (p.curves.length && p.length > 1e-9) out.push({ p, src })
    }
  })
  return out
}

/** The closed areas formed by the sources' outlines, wherever they cross, overlap or touch (open paths included). */
export function regions(srcs: RegionSource[]): Region[] {
  const list = sourcePaths(srcs)
  if (!list.length) return []
  let box = list[0].p.bounds
  for (const { p } of list) box = box.unite(p.bounds)
  const extent = Math.max(box.width, box.height)
  const tol = Math.max(extent * 1e-6, 4e-7)

  // Where curves cross, overlap or touch: both are cut there.
  const index = new Map(list.map(({ p }, i) => [p, i]))
  const cuts = list.map(() => [] as Cut[])
  const note = (loc: paper.CurveLocation | null | undefined) => {
    const i = loc ? index.get(loc.path) : undefined
    if (loc && i !== undefined) cuts[i].push({ index: loc.index, time: loc.time })
  }
  for (let i = 0; i < list.length; i++)
    for (let j = i; j < list.length; j++) {
      const a = list[i].p
      const b = list[j].p
      if (i !== j && !a.bounds.expand(4 * tol).intersects(b.bounds)) continue
      // No path: where a crosses itself.
      for (const loc of a.getIntersections((i === j ? undefined : b) as paper.PathItem)) {
        note(loc)
        note(loc.intersection)
      }
    }
  // Paper.js misses some places where a node only touches another outline (a circle's node on the side of a box
  // round it): cut the other outline there too.
  for (let i = 0; i < list.length; i++)
    for (const s of list[i].p.segments)
      for (let j = 0; j < list.length; j++) {
        const b = list[j].p
        if (j === i || !b.bounds.expand(4 * tol).contains(s.point)) continue
        const loc = b.getNearestLocation(s.point)
        if (loc && loc.point.getDistance(s.point) <= 4 * tol) cuts[j].push({ index: loc.index, time: loc.time })
      }

  // The pieces between cuts, their ends snapped onto shared vertices.
  const verts: Pt[] = []
  const grid = new Map<string, number[]>()
  const cell = 2 * tol
  const vertex = (x: number, y: number) => {
    const gx = Math.floor(x / cell)
    const gy = Math.floor(y / cell)
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const k of grid.get(`${gx + dx},${gy + dy}`) ?? []) if (Math.abs(verts[k].x - x) <= tol && Math.abs(verts[k].y - y) <= tol) return k
    verts.push({ x, y })
    const key = `${gx},${gy}`
    grid.set(key, [...(grid.get(key) ?? []), verts.length - 1])
    return verts.length - 1
  }
  interface Edge {
    v: Cubic
    a: number
    b: number
    srcs: number[]
  }
  const edges: Edge[] = []
  const byEnds = new Map<string, Edge[]>()
  const near = (v: Cubic, q: paper.Point) => curveOf(v).getNearestPoint(q).getDistance(q) <= 20 * tol
  list.forEach(({ p, src }, i) => {
    for (const piece of cutCubics(p, cuts[i]) ?? [cubicsOf(p)])
      for (const v of piece) {
        if (hull(v) <= tol) continue
        const a = vertex(v[0], v[1])
        const b = vertex(v[6], v[7])
        const A = verts[a]
        const B = verts[b]
        const w = [A.x, A.y, v[2] + A.x - v[0], v[3] + A.y - v[1], v[4] + B.x - v[6], v[5] + B.y - v[7], B.x, B.y]
        // The same piece twice (outlines that overlap): one edge.
        const key = a < b ? `${a},${b}` : `${b},${a}`
        const same = byEnds.get(key) ?? []
        const dup = same.find((o) => near(o.v, Bez.getPoint(w, 0.5)) && near(w, Bez.getPoint(o.v, 0.5)))
        if (dup) {
          if (!dup.srcs.includes(src)) dup.srcs.push(src)
          continue
        }
        const e = { v: w, a, b, srcs: [src] }
        same.push(e)
        byEnds.set(key, same)
        edges.push(e)
      }
  })

  // Loose ends (an open path's ends, a line that stops inside an area) close nothing: drop them.
  const deg = new Array<number>(verts.length).fill(0)
  for (const e of edges) {
    deg[e.a]++
    deg[e.b]++
  }
  const live = edges.map(() => true)
  for (let again = true; again; ) {
    again = false
    edges.forEach((e, i) => {
      if (!live[i] || (deg[e.a] >= 2 && deg[e.b] >= 2)) return
      live[i] = false
      deg[e.a]--
      deg[e.b]--
      again = true
    })
  }
  const E = edges.filter((_, i) => live[i])
  if (!E.length) return []

  // Half-edges: 2k runs edge k forwards, 2k + 1 backwards. Round each vertex they are sorted by the direction they
  // leave in (curves leaving in the same direction by which way they bend).
  const cubic = (h: number) => (h & 1 ? reversed(E[h >> 1].v) : E[h >> 1].v)
  const start = (h: number) => (h & 1 ? E[h >> 1].b : E[h >> 1].a)
  const dirOf = (h: number): [number, number] => {
    const v = cubic(h)
    let a = 0
    for (const k of [2, 4, 6])
      if (Math.hypot(v[k] - v[0], v[k + 1] - v[1]) > 1e-12) {
        a = Math.atan2(v[k + 1] - v[1], v[k] - v[0])
        break
      }
    const q = Bez.getPoint(v, 1 / 64)
    let bend = Math.atan2(q.y - v[1], q.x - v[0]) - a
    bend = ((((bend + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI
    return [a, bend]
  }
  const around = new Map<number, number[]>()
  const dirs: [number, number][] = []
  for (let h = 0; h < E.length * 2; h++) {
    dirs[h] = dirOf(h)
    const v = start(h)
    around.set(v, [...(around.get(v) ?? []), h])
  }
  const pos: number[] = []
  for (const hs of around.values()) {
    hs.sort((x, y) => (Math.abs(dirs[x][0] - dirs[y][0]) > 1e-9 ? dirs[x][0] - dirs[y][0] : dirs[x][1] - dirs[y][1]))
    hs.forEach((h, i) => (pos[h] = i))
  }
  // Arriving at a vertex, leave along the next edge round it the other way (the sharpest turn).
  const next = (h: number) => {
    const t = h ^ 1
    const hs = around.get(start(t))!
    return hs[(pos[t] - 1 + hs.length) % hs.length]
  }

  // Trace every loop of half-edges. Bounded areas wind one way; the outside of each connected outline the other.
  const parent = verts.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  for (const e of E) parent[find(e.a)] = find(e.b)
  const seen = new Uint8Array(E.length * 2)
  const minArea = Math.max(extent * extent * 1e-9, 1e-14)
  const faces: { hs: number[]; path: paper.Path; area: number; comp: number }[] = []
  for (let h0 = 0; h0 < E.length * 2; h0++) {
    if (seen[h0]) continue
    const hs: number[] = []
    let h = h0
    while (!seen[h]) {
      seen[h] = 1
      hs.push(h)
      h = next(h)
    }
    if (h !== h0) continue
    const area = hs.reduce((s, k) => s + Bez.getArea(cubic(k)), 0)
    if (area < minArea) continue
    faces.push({ hs, path: pathOfCubics(hs.map(cubic), true), area, comp: find(start(h0)) })
  }

  const filled = srcs.map((s) => (s.filled && s.d.trim() ? new paper.CompoundPath({ pathData: s.d, insert: false, fillRule: s.evenOdd ? 'evenodd' : 'nonzero' }) : null))
  return faces.map((f) => {
    // Outlines inside this area that don't touch it are holes in it.
    const holes = faces.filter((g) => g.comp !== f.comp && f.path.bounds.contains(g.path.bounds) && f.path.contains(new paper.Point(verts[start(g.hs[0])])))
    let item: paper.PathItem = f.path
    for (const g of holes) item = item.subtract(g.path, { insert: false })
    const inside = item.interiorPoint
    const edgeSrcs = new Set<number>()
    for (const g of [f, ...holes]) for (const h of g.hs) for (const s of E[h >> 1].srcs) edgeSrcs.add(s)
    return {
      d: item.pathData,
      area: holes.length ? Math.abs(areaOfItem(item)) : f.area,
      inside: { x: inside.x, y: inside.y },
      covered: filled.flatMap((s, i) => (s?.contains(inside) ? [i] : [])),
      edges: [...edgeSrcs].sort((a, b) => a - b),
    }
  })
}

const regionItems = new WeakMap<Region, paper.PathItem>()

/** The region under a point. */
export function regionAt(rs: Region[], p: Pt): Region | null {
  const pt = new paper.Point(p.x, p.y)
  for (const r of rs) {
    let item = regionItems.get(r)
    if (!item) regionItems.set(r, (item = new paper.CompoundPath({ pathData: r.d, insert: false })))
    if (item.bounds.contains(pt) && item.contains(pt)) return r
  }
  return null
}

/** Shapes merged into one. */
export function unite(ds: string[]): string {
  return booleanAll(ds.map((d) => ({ d })), 'unite')
}

/** A filled shape cut along the line from a to b (Cut on a filled path): its pieces, the parts the line misses kept as
 *  one. Null when the line doesn't cut it apart. */
export function knife(d: string, evenOdd: boolean, a: Pt, b: Pt): string[] | null {
  // Its filled area first, so the shape's own crossings and overlaps don't cut it.
  const area = prepared(d, evenOdd).unite(new paper.Path({ insert: false }), { insert: false }).pathData
  const rs = regions([{ d: area, filled: true }, { d: `M${a.x} ${a.y} L${b.x} ${b.y}` }]).filter((r) => r.covered.includes(0))
  const cut = rs.filter((r) => r.edges.includes(1))
  if (cut.length < 2) return null
  const rest = rs.filter((r) => !r.edges.includes(1))
  return [...cut.map((r) => r.d), ...(rest.length ? [unite(rest.map((r) => r.d))] : [])]
}

/** A path's outline cut where the line from a to b crosses it (Cut on an unfilled path): each piece is an open
 *  contour, and the contours it misses stay together (`rest`, may be empty). Null when it crosses nothing. */
export function splitAt(d: string, a: Pt, b: Pt): { pieces: string[]; rest: string } | null {
  const line = new paper.Path({ segments: [new paper.Point(a.x, a.y), new paper.Point(b.x, b.y)], insert: false })
  const pieces: string[] = []
  const rest: Contour[] = []
  for (const c of parse(d)) {
    const p = toPaper(c)
    const cut = c.nodes.length > 1 ? cutCubics(p, cutsOf(p.getIntersections(line))) : null
    if (!cut) rest.push(c)
    else for (const piece of cut) pieces.push(toPathData([contourOf(piece)]))
  }
  return pieces.length ? { pieces, rest: toPathData(rest) } : null
}

/** The outline of a pointer stroke `width` wide, with round ends and joins. */
function strokeOutline(pts: Pt[], width: number): paper.PathItem {
  const r = width / 2
  const P = (x: number, y: number) => new paper.Point(x, y)
  const ps: Pt[] = []
  for (const p of pts) if (!ps.length || Math.hypot(p.x - ps[ps.length - 1].x, p.y - ps[ps.length - 1].y) >= r / 2) ps.push(p)
  const last = pts[pts.length - 1]
  if (ps[ps.length - 1] !== last) ps.push(last)
  const parts: paper.PathItem[] = []
  ps.forEach((b, i) => {
    parts.push(new paper.Path.Circle({ center: P(b.x, b.y), radius: r, insert: false }))
    const a = ps[i - 1]
    const l = a ? Math.hypot(b.x - a.x, b.y - a.y) : 0
    if (l < 1e-9) return
    // A hair narrower than the circles, so its sides never just touch them.
    const nx = (-(b.y - a.y) / l) * r * 0.995
    const ny = ((b.x - a.x) / l) * r * 0.995
    parts.push(new paper.Path({ segments: [P(a.x + nx, a.y + ny), P(b.x + nx, b.y + ny), P(b.x - nx, b.y - ny), P(a.x - nx, a.y - ny)], closed: true, insert: false }))
  })
  // Merged in pairs, so each union stays small.
  let level = parts
  while (level.length > 1) {
    const up: paper.PathItem[] = []
    for (let i = 0; i < level.length; i += 2) up.push(level[i + 1] ? level[i].unite(level[i + 1], { insert: false }) : level[i])
    level = up
  }
  return level[0]
}

/** A path with a pointer stroke `width` wide rubbed out (the Eraser): a filled path loses the area under the stroke,
 *  an unfilled one the parts of its outline under it. '' when nothing is left, null when the stroke misses it. */
export function erase(d: string, evenOdd: boolean, filled: boolean, pts: Pt[], width: number): string | null {
  if (!pts.length || !d.trim()) return null
  const brush = strokeOutline(pts, width)
  if (!new paper.CompoundPath({ pathData: d, insert: false }).bounds.expand(1e-6).intersects(brush.bounds)) return null
  if (filled) {
    const before = prepared(d, evenOdd)
    const after = before.subtract(brush, { insert: false })
    const a0 = Math.abs(areaOfItem(before))
    if (Math.abs(Math.abs(areaOfItem(after)) - a0) <= 1e-9 * Math.max(1, a0)) return null
    return after.pathData
  }
  const kept: Contour[] = []
  let changed = false
  for (const c of parse(d)) {
    const p = toPaper(c)
    const pieces = c.nodes.length > 1 ? cutCubics(p, cutsOf(p.getIntersections(brush))) : null
    if (!pieces) {
      // Wholly under the stroke, or wholly outside it.
      if (brush.contains(P0(c))) changed = true
      else kept.push(c)
      continue
    }
    changed = true
    for (const piece of pieces) {
      const pp = pathOfCubics(piece, false)
      if (!brush.contains(pp.getPointAt(pp.length / 2))) kept.push(fromPaper(pp))
    }
  }
  return changed ? toPathData(kept) : null
}

const P0 = (c: Contour) => new paper.Point(c.nodes[0].x, c.nodes[0].y)

// -- outline stroke (phase 2 step 8; tested in scripts/geometry-bench/outline.ts) ----------------------------------
//
// A stroke's outline as canvas draws it: each curve swept by its normals (half the width each side), joins at
// corners, caps at open ends, dashes cut first. Curves are cut into pieces that turn little, and each piece's two
// offsets are fitted with cubics (checked against the true offset and cut again until close). Pieces whose inside
// offset doesn't fold over make bands (the left offset forwards, the right one back, joins and caps inline), all
// wound the same way; a piece tighter than the half-width (its inside offset folds over) is a bow-tie of its own. The
// bands are resolved with the non-zero rule and the bow-ties united with them (Paper.js booleans).

export type StrokeJoin = 'miter' | 'round' | 'bevel'
export type StrokeCap = 'none' | 'round' | 'square'
export interface StrokeOptions {
  width: number
  join?: StrokeJoin
  cap?: StrokeCap
  /** Canvas's: a miter longer than this many half-widths becomes a bevel (default 10). */
  miterLimit?: number
  dash?: number[]
  dashOffset?: number
  /** Inside: the part of a stroke twice as wide inside the fill; outside: the part outside it (as Leafer draws them). */
  align?: 'center' | 'inside' | 'outside'
  /** The fill rule, for inside and outside. */
  evenOdd?: boolean
  /** A variable width: the width along each contour (widthAt), as a share of `width`. */
  widths?: WidthPoint[]
}

/** A width point of a variable width stroke: at `t` (0 to 1, a share of a contour's length) the stroke is `w` times its
 *  width. Between points the width eases from one to the next (smoothstep); before the first and after the last it
 *  stays. */
export interface WidthPoint {
  t: number
  w: number
}

/** The width (a share of the stroke's) at `t` along a contour. */
export function widthAt(points: WidthPoint[], t: number): number {
  if (!points.length) return 1
  const ps = [...points].sort((a, b) => a.t - b.t)
  if (t <= ps[0].t) return ps[0].w
  for (let i = 1; i < ps.length; i++) {
    const a = ps[i - 1]
    const b = ps[i]
    if (t > b.t) continue
    const span = b.t - a.t
    const u = span > 0 ? (t - a.t) / span : 1
    return a.w + (b.w - a.w) * u * u * (3 - 2 * u)
  }
  return ps[ps.length - 1].w
}

/** The widest a profile makes a stroke (a share of its width). */
export const widestOf = (points: WidthPoint[]) => (points.length ? Math.max(0, ...points.map((p) => p.w)) : 1)


const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y
const unit = (a: Pt): Pt => {
  const l = len(a)
  return l > 0 ? { x: a.x / l, y: a.y / l } : { x: 1, y: 0 }
}
const cubicPoint = (v: Cubic, t: number): Pt => {
  const u = 1 - t
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t
  return { x: a * v[0] + b * v[2] + c * v[4] + d * v[6], y: a * v[1] + b * v[3] + c * v[5] + d * v[7] }
}
const cubicD1 = (v: Cubic, t: number): Pt => {
  const u = 1 - t
  const a = 3 * u * u, b = 6 * u * t, c = 3 * t * t
  return { x: a * (v[2] - v[0]) + b * (v[4] - v[2]) + c * (v[6] - v[4]), y: a * (v[3] - v[1]) + b * (v[5] - v[3]) + c * (v[7] - v[5]) }
}
const cubicD2 = (v: Cubic, t: number): Pt => {
  const u = 1 - t
  return { x: 6 * (u * (v[4] - 2 * v[2] + v[0]) + t * (v[6] - 2 * v[4] + v[2])), y: 6 * (u * (v[5] - 2 * v[3] + v[1]) + t * (v[7] - 2 * v[5] + v[3])) }
}
const cubicSize = (v: Cubic) => Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[6]), Math.abs(v[7]), 1)

/** The direction of a cubic at t (where a handle has no length, towards the next control point). */
function tangentAt(v: Cubic, t: number): Pt {
  const d = cubicD1(v, t)
  if (len(d) > 1e-9 * cubicSize(v)) return unit(d)
  const P = (i: number): Pt => ({ x: v[i * 2], y: v[i * 2 + 1] })
  const tries = t < 0.5 ? [[0, 2], [0, 3], [1, 3]] : [[1, 3], [0, 3], [0, 2]]
  for (const [i, j] of tries) {
    const w = sub(P(j), P(i))
    if (len(w) > 1e-12 * cubicSize(v)) return unit(w)
  }
  return { x: 1, y: 0 }
}
/** Left of the direction of travel (y down: a quarter turn anticlockwise on screen). */
const leftOf = (t: Pt): Pt => ({ x: t.y, y: -t.x })
/** Curvature towards the left at t (0 where the curve has no speed). */
function curvLeft(v: Cubic, t: number): number {
  const d1 = cubicD1(v, t)
  const s = len(d1)
  if (s < 1e-9 * cubicSize(v)) return 0
  return -cross(d1, cubicD2(v, t)) / (s * s * s)
}
const turnOf = (a: Pt, b: Pt) => Math.atan2(cross(a, b), dot(a, b))

const seg = (a: Pt, b: Pt): Cubic => [a.x, a.y, a.x, a.y, b.x, b.y, b.x, b.y]
const endOf = (vs: Cubic[]): Pt => {
  const v = vs[vs.length - 1]
  return { x: v[6], y: v[7] }
}
const startOf = (vs: Cubic[]): Pt => ({ x: vs[0][0], y: vs[0][1] })
const angleOf = (p: Pt) => Math.atan2(p.y, p.x)

/** An arc round c from angle a0 through `sweep` (radians), as cubics. */
function arcCubics(c: Pt, r: number, a0: number, sweep: number): Cubic[] {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9))
  const dt = sweep / n
  const k = (4 / 3) * Math.tan(dt / 4) * r
  const out: Cubic[] = []
  for (let i = 0; i < n; i++) {
    const a = a0 + i * dt
    const b = a + dt
    const p = { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r }
    const q = { x: c.x + Math.cos(b) * r, y: c.y + Math.sin(b) * r }
    out.push([p.x, p.y, p.x - Math.sin(a) * k, p.y + Math.cos(a) * k, q.x + Math.sin(b) * k, q.y - Math.cos(b) * k, q.x, q.y])
  }
  return out
}

/** A distance from a curve that changes along it (a variable width stroke's half-width), by the curve's time. */
type Radius = number | ((t: number) => number)
const radiusAt = (r: Radius, t: number) => (typeof r === 'number' ? r : r(t))
const negate = (r: Radius): Radius => (typeof r === 'number' ? -r : (t: number) => -r(t))
/** The same radius on the part of a curve from `a` to `b` (the part's own times). */
const partOf = (r: Radius, a: number, b: number): Radius => (typeof r === 'number' ? r : (t: number) => r(a + (b - a) * t))

/** One side's offset of a short cubic (`r` to its left; negative: to its right), fitted with cubics: the ends moved
 *  along the normals, the handles kept in their directions with lengths that put the middle on the true offset (when
 *  the end directions are parallel, scaled by the curvature instead), cut in half until within `tol`. With a radius
 *  that changes along the curve the handles go the way the offset goes at its ends instead. */
function offsetCubic(v: Cubic, r: Radius, tol: number, depth = 0): Cubic[] {
  const at = (t: number) => add(cubicPoint(v, t), mul(leftOf(tangentAt(v, t)), radiusAt(r, t)))
  let t0 = tangentAt(v, 0)
  let t1 = tangentAt(v, 1)
  const q0 = at(0)
  const q3 = at(1)
  if (typeof r !== 'number') {
    const h = 1e-4
    const d0 = sub(at(h), q0)
    const d1 = sub(q3, at(1 - h))
    if (len(d0) > 1e-9 * cubicSize(v)) t0 = unit(d0)
    if (len(d1) > 1e-9 * cubicSize(v)) t1 = unit(d1)
  }
  const V = mul(sub(at(0.5), mul(add(q0, q3), 0.5)), 8 / 3)
  const det = -cross(t0, t1)
  let a: number, b: number
  if (Math.abs(det) > 1e-3) {
    // a·t0 − b·t1 = V
    a = (V.x * -t1.y + t1.x * V.y) / det
    b = (t0.x * V.y - V.x * t0.y) / det
  } else if (typeof r === 'number') {
    a = Math.hypot(v[2] - v[0], v[3] - v[1]) * (1 - r * curvLeft(v, 0))
    b = Math.hypot(v[6] - v[4], v[7] - v[5]) * (1 - r * curvLeft(v, 1))
  } else a = b = len(sub(q3, q0)) / 3
  const fit: Cubic = [q0.x, q0.y, q0.x + t0.x * a, q0.y + t0.y * a, q3.x - t1.x * b, q3.y - t1.y * b, q3.x, q3.y]
  if (depth < 10) {
    // Both ways: the true offset near the fit, and the fit near the true offset (a polyline of it).
    const c = curveOf(fit)
    const split = () => [...offsetCubic(Bez.getPart(v, 0, 0.5), partOf(r, 0, 0.5), tol, depth + 1), ...offsetCubic(Bez.getPart(v, 0.5, 1), partOf(r, 0.5, 1), tol, depth + 1)]
    for (const t of [0.15, 0.3, 0.5, 0.7, 0.85]) {
      const o = at(t)
      const q = new paper.Point(o.x, o.y)
      if (c.getNearestPoint(q).getDistance(q) > tol) return split()
    }
    const poly = Array.from({ length: 33 }, (_, i) => at(i / 32))
    for (const t of [0.1, 0.25, 0.4, 0.6, 0.75, 0.9]) if (distToPolyline(cubicPoint(fit, t), poly) > tol * 2) return split()
  }
  return [fit]
}

function distToPolyline(p: Pt, poly: Pt[]): number {
  let best = Infinity
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1]
    const d = sub(poly[i], a)
    const l2 = dot(d, d)
    const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), d) / l2)) : 0
    best = Math.min(best, len(sub(p, add(a, mul(d, t)))))
  }
  return best
}

/** A curve cut into pieces that each turn less than 30° (their offsets fit well). */
function turnPieces(v: Cubic, out: Cubic[], depth = 0) {
  let turn = 0
  let prev = tangentAt(v, 0)
  for (let i = 1; i <= 8; i++) {
    const t = tangentAt(v, i / 8)
    turn += Math.abs(turnOf(prev, t))
    prev = t
  }
  if (turn > Math.PI / 6 && depth < 12 && hull(v) > 1e-6 * cubicSize(v)) {
    turnPieces(Bez.getPart(v, 0, 0.5), out, depth + 1)
    turnPieces(Bez.getPart(v, 0.5, 1), out, depth + 1)
  } else out.push(v)
}

/** Where a piece is tightest, and its curvature there. */
function sharpest(v: Cubic): { t: number; k: number } {
  let best = { t: 0, k: 0 }
  for (let i = 0; i <= 24; i++) {
    const k = Math.abs(curvLeft(v, i / 24))
    if (k > best.k) best = { t: i / 24, k }
  }
  return best
}

/** Whether a piece's inside offset folds over (the curve is tighter than r somewhere on it). */
function folds(v: Cubic, r: number) {
  return sharpest(v).k * r >= 0.95
}

/** Cubics joined end to end (a start that misses the previous end gets a line to it, or is snapped onto it). */
class Chain {
  list: Cubic[] = []
  push(...vs: Cubic[]) {
    for (let v of vs) {
      if (this.list.length) {
        const e = endOf(this.list)
        const dx = e.x - v[0]
        const dy = e.y - v[1]
        if (Math.hypot(dx, dy) > 1e-7 * cubicSize(v)) this.list.push(seg(e, { x: v[0], y: v[1] }))
        else if (dx || dy) v = [e.x, e.y, v[2] + dx, v[3] + dy, v[4], v[5], v[6], v[7]]
      }
      this.list.push(v)
    }
  }
  to(p: Pt) {
    if (!this.list.length) return
    const e = endOf(this.list)
    if (Math.hypot(p.x - e.x, p.y - e.y) > 1e-9 * Math.max(1, Math.abs(p.x), Math.abs(p.y))) this.list.push(seg(e, p))
  }
}
const reverseAll = (vs: Cubic[]) => [...vs].reverse().map(reversed)

/** How the bands are wound (a straight band's way round). */
const BAND_CW = new paper.Path({ segments: [new paper.Point(0, -1), new paper.Point(10, -1), new paper.Point(10, 1), new paper.Point(0, 1)], closed: true, insert: false }).clockwise

interface StrokeParts {
  /** Shapes (each one or more closed contours) wound the same way, filled non-zero. */
  bands: Cubic[][][]
  /** Shapes that may cross themselves (bow-ties). */
  extra: Cubic[][]
}
type StrokeStyle = { join: StrokeJoin; cap: StrokeCap; miterLimit: number }

/** One contour's stroke (`vs`: its cubics, end to end) into `out`. `r` is the half-width; with `R` it changes along
 *  the contour (`R(s)`: the half-width at length s, counted from `s0`, where this contour or dash starts on its path),
 *  and `r` is its largest. */
function strokeContour(vs: Cubic[], closed: boolean, r: number, o: StrokeStyle, out: StrokeParts, R?: (s: number) => number, s0 = 0) {
  const scale = Math.max(1, ...vs.map(cubicSize))
  vs = vs.filter((v) => hull(v) > 1e-9 * scale)
  if (!vs.length) return
  const tol = Math.max(0.005, r * 1e-3)
  // The pieces, each knowing whether a corner comes before it (where the previous curve ends).
  const pieces: { v: Cubic; corner: boolean; fold: boolean; r: Radius }[] = []
  // Cusps inside a curve (its direction turns back): a circle there, as Skia draws them.
  const cusps: { p: Pt; i: number }[] = []
  vs.forEach((v, i) => {
    const ps: Cubic[] = []
    turnPieces(v, ps)
    const prev = i > 0 ? vs[i - 1] : closed ? vs[vs.length - 1] : null
    const corner = !!prev && Math.abs(turnOf(tangentAt(prev, 1), tangentAt(v, 0))) > 0.01
    ps.forEach((p, k) => {
      const cusp = k > 0 && Math.abs(turnOf(tangentAt(ps[k - 1], 1), tangentAt(p, 0))) > 0.1
      if (cusp) cusps.push({ p: { x: p[0], y: p[1] }, i: pieces.length })
      pieces.push({ v: p, corner: (k === 0 && corner) || cusp, fold: false, r })
    })
  })
  // A changing half-width: each piece's by its time, from lengths along it (16 chords; the pieces turn little).
  if (R) {
    let s = s0
    for (const p of pieces) {
      const cum = [0]
      let prev = cubicPoint(p.v, 0)
      for (let k = 1; k <= 16; k++) {
        const q = cubicPoint(p.v, k / 16)
        cum.push(cum[k - 1] + Math.hypot(q.x - prev.x, q.y - prev.y))
        prev = q
      }
      const start = s
      p.r = (t: number) => {
        const x = Math.max(0, Math.min(16, t * 16))
        const k = Math.min(15, Math.floor(x))
        return R(start + cum[k] + (cum[k + 1] - cum[k]) * (x - k))
      }
      s += cum[16]
    }
  }
  for (const p of pieces) p.fold = folds(p.v, typeof p.r === 'number' ? p.r : Math.max(p.r(0), p.r(0.5), p.r(1), p.r(sharpest(p.v).t)))
  for (const c of cusps) out.bands.push([arcCubics(c.p, radiusAt(pieces[c.i].r, 0), 0, 2 * Math.PI)])
  const n = pieces.length
  const before = (i: number) => pieces[(i - 1 + n) % n].v
  const nodeOf = (i: number): Pt => ({ x: pieces[i].v[0], y: pieces[i].v[1] })
  const rStart = (i: number) => radiusAt(pieces[i].r, 0)
  const rEnd = (i: number) => radiusAt(pieces[i].r, 1)
  // The side a corner turns away from (its outside): 1 left, -1 right.
  const outside = (i: number) => (cross(tangentAt(before(i), 1), tangentAt(pieces[i].v, 0)) > 0 ? 1 : -1)
  // The join on the outside of corner i, from the end of the offset before it to the start of the one after.
  const join = (i: number): Cubic[] => {
    const p = nodeOf(i)
    const rr = rStart(i)
    const ta = tangentAt(before(i), 1)
    const tb = tangentAt(pieces[i].v, 0)
    const s = outside(i)
    const na = mul(leftOf(ta), s * rr)
    const nb = mul(leftOf(tb), s * rr)
    const A = add(p, na)
    const B = add(p, nb)
    if (o.join === 'round') return arcCubics(p, rr, angleOf(na), turnOf(na, nb))
    if (o.join === 'miter') {
      // Canvas: the miter's length over the half-width is 1 / cos(turn / 2).
      const half = Math.sqrt(Math.max(0, (1 + dot(ta, tb)) / 2))
      if (half > 1e-9 && 1 / half <= o.miterLimit) {
        const m = add(na, nb)
        const tip = add(p, mul(m, (rr * rr) / dot(m, na)))
        return [seg(A, tip), seg(tip, B)]
      }
    }
    return [seg(A, B)]
  }
  // A cap of half-width rr from `from` (the right offset's end) round the end at p (t points out of the stroke) to `to`.
  const cap = (p: Pt, t: Pt, from: Pt, to: Pt, rr: number): Cubic[] => {
    if (o.cap === 'round') return arcCubics(p, rr, angleOf(sub(from, p)), cross(sub(from, p), t) > 0 ? Math.PI : -Math.PI)
    if (o.cap === 'square') {
      const a = add(from, mul(t, rr))
      const b = add(to, mul(t, rr))
      return [seg(from, a), seg(a, b), seg(b, to)]
    }
    return [seg(from, to)]
  }
  // A cap or a join on its own, wound like the bands.
  const alone = (shape: Cubic[]) => {
    const p = pathOfCubics(shape, true)
    if (Math.abs(p.area) < 1e-12) return
    if (p.clockwise !== BAND_CW) p.reverse()
    out.bands.push([cubicsOf(p)])
  }
  // The join on its own: a wedge from just inside the corner (so its sides cross the bands' ends instead of lying on
  // them) out to the join.
  const joinAlone = (i: number) => {
    const j = join(i)
    const s = outside(i)
    const bis = unit(add(leftOf(tangentAt(before(i), 1)), leftOf(tangentAt(pieces[i].v, 0))))
    const p = sub(nodeOf(i), mul(bis, s * rStart(i) * 1e-3))
    alone([seg(p, startOf(j)), ...j, seg(endOf(j), p)])
  }
  const capAlone = (p: Pt, t: Pt, rr: number) => {
    const nl = mul(leftOf(t), rr)
    const a = add(p, nl)
    const b = sub(p, nl)
    alone([...cap(p, t, b, a, rr), seg(a, b)])
  }

  if (closed && !pieces.some((p) => p.fold || p.corner)) {
    // A smooth loop: the left offset forwards and the right one backwards, each a loop.
    const L = new Chain()
    const Rt = new Chain()
    for (const p of pieces) {
      L.push(...offsetCubic(p.v, p.r, tol))
      Rt.push(...offsetCubic(p.v, negate(p.r), tol))
    }
    L.to(startOf(L.list))
    Rt.to(startOf(Rt.list))
    out.bands.push([L.list, reverseAll(Rt.list)])
    return
  }

  // A band for each run between corners and folding pieces (each wound the same way, so they add up), joins on their
  // own. A closed contour starts at a corner or after a folding piece.
  const f = closed ? pieces.findIndex((p, i) => p.corner || pieces[(i - 1 + n) % n].fold) : 0
  const order = pieces.map((_, k) => (f + k) % n)
  let L: Chain | null = null
  let Rt: Chain | null = null
  let startCap: Cubic[] | null = null
  const finish = (endCap: Cubic[] | null) => {
    if (!L || !Rt || !L.list.length) return
    const band = new Chain()
    band.push(...L.list)
    if (endCap) band.push(...endCap)
    band.to(startOf(reverseAll(Rt.list)))
    band.push(...reverseAll(Rt.list))
    if (startCap) band.push(...startCap)
    band.to(startOf(L.list))
    out.bands.push([band.list])
    L = Rt = null
    startCap = null
  }
  let lastDot: Pt | null = null
  const isCusp = (i: number) => cusps.some((c) => c.i === i)
  order.forEach((i, k) => {
    const p = pieces[i]
    const first = k === 0
    const last = k === n - 1
    const t0 = tangentAt(p.v, 0)
    const t1 = tangentAt(p.v, 1)
    if (p.corner && (closed || !first)) {
      finish(null)
      if (!isCusp(i)) joinAlone(i)
    }
    if (p.fold) {
      finish(null)
      // Near a cusp (tighter than 0.15 units): a circle, as Skia draws cusps (its bow-tie would be two slivers meeting
      // at one point, which unions get wrong).
      const sharp = sharpest(p.v)
      if (sharp.k > 1 / 0.15) {
        const c = cubicPoint(p.v, sharp.t)
        if (!lastDot || Math.hypot(c.x - lastDot.x, c.y - lastDot.y) > 0.02) out.bands.push([arcCubics(c, radiusAt(p.r, sharp.t), 0, 2 * Math.PI)])
        lastDot = c
        return
      }
      // Reaching a little into smooth neighbours, so its ends cross theirs instead of lying on them (unions lose parts
      // along shared straight edges).
      const t0e = (closed || !first) && !p.corner ? -0.02 : 0
      const t1e = (closed || !last) && !pieces[(i + 1) % n].corner ? 1.02 : 1
      const ext = t0e || t1e !== 1 ? Bez.getPart(p.v, t0e, t1e) : p.v
      const re = partOf(typeof p.r === 'number' ? p.r : (t: number) => (p.r as (t: number) => number)(Math.max(0, Math.min(1, t))), t0e, t1e)
      const lv = offsetCubic(ext, re, tol)
      const rv = offsetCubic(ext, negate(re), tol)
      const bow = new Chain()
      bow.push(...lv)
      bow.to(endOf(rv))
      bow.push(...reverseAll(rv))
      bow.to(startOf(lv))
      out.extra.push(bow.list)
      if (!closed && first && o.cap !== 'none') capAlone(nodeOf(i), mul(t0, -1), rStart(i))
      if (!closed && last && o.cap !== 'none') capAlone({ x: p.v[6], y: p.v[7] }, t1, rEnd(i))
      return
    }
    const lv = offsetCubic(p.v, p.r, tol)
    const rv = offsetCubic(p.v, negate(p.r), tol)
    if (!L || !Rt) {
      L = new Chain()
      Rt = new Chain()
      if (!closed && first) startCap = cap(nodeOf(i), mul(t0, -1), startOf(rv), startOf(lv), rStart(i))
    }
    L.push(...lv)
    Rt.push(...rv)
    if (last) finish(!closed ? cap({ x: p.v[6], y: p.v[7] }, t1, endOf(L.list), endOf(Rt.list), rEnd(i)) : null)
  })
  finish(null)
}

/** Lengths along a contour's cubics, sampled finely (Paper.js's curve length is off by up to a few tenths of a percent
 *  on curves that turn sharply, which moves dashes). */
class Measure {
  private cum: Float64Array[] = []
  readonly total: number
  constructor(readonly vs: Cubic[]) {
    let total = 0
    for (const v of vs) {
      const n = Math.max(16, Math.min(8192, Math.ceil(hull(v) / 0.02)))
      const c = new Float64Array(n + 1)
      let prev = cubicPoint(v, 0)
      for (let i = 1; i <= n; i++) {
        const q = cubicPoint(v, i / n)
        c[i] = c[i - 1] + Math.hypot(q.x - prev.x, q.y - prev.y)
        prev = q
      }
      for (let i = 0; i <= n; i++) c[i] += total
      total = c[n]
      this.cum.push(c)
    }
    this.total = total
  }
  /** The curve and time at a length. */
  at(s: number): { index: number; time: number } {
    s = Math.max(0, Math.min(this.total, s))
    let k = 0
    while (k < this.cum.length - 1 && this.cum[k][this.cum[k].length - 1] < s) k++
    const c = this.cum[k]
    let lo = 0
    let hi = c.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (c[mid] < s) lo = mid
      else hi = mid
    }
    const span = c[hi] - c[lo]
    return { index: k, time: (lo + (span > 0 ? (s - c[lo]) / span : 0)) / (c.length - 1) }
  }
}

/** A contour's cubics between two lengths along it. */
function sliceCubics(m: Measure, a: number, b: number): Cubic[] {
  const la = m.at(a)
  const lb = m.at(b)
  const out: Cubic[] = []
  for (let i = la.index; i <= lb.index; i++) {
    const t0 = i === la.index ? la.time : 0
    const t1 = i === lb.index ? lb.time : 1
    if (t1 - t0 > 1e-12) out.push(t0 === 0 && t1 === 1 ? m.vs[i] : Bez.getPart(m.vs[i], t0, t1))
  }
  return out
}

/** Canvas's dashes along one contour: the parts that are on (the pattern starts again on each contour). */
function dashPieces(vs: Cubic[], dash: number[], offset: number): { vs: Cubic[]; at: Pt; dir: Pt; from: number }[] {
  const m = new Measure(vs)
  const pat = dash.length % 2 ? [...dash, ...dash] : dash
  const total = pat.reduce((s, x) => s + x, 0)
  const L = m.total
  const out: { vs: Cubic[]; at: Pt; dir: Pt; from: number }[] = []
  let phase = ((offset % total) + total) % total
  let i = 0
  while (phase > 0 && phase >= pat[i]) {
    phase -= pat[i]
    i = (i + 1) % pat.length
  }
  for (let s = -phase, guard = 0; s < L && guard < 100000; guard++) {
    const b = s + pat[i]
    if (i % 2 === 0 && b >= 0) {
      const a2 = Math.max(0, s)
      const b2 = Math.min(L, b)
      const loc = m.at(a2)
      out.push({ vs: b2 > a2 ? sliceCubics(m, a2, b2) : [], at: cubicPoint(vs[loc.index], loc.time), dir: tangentAt(vs[loc.index], loc.time), from: a2 })
    }
    s = b
    i = (i + 1) % pat.length
  }
  return out
}

/** A dot where a contour or dash has no length: canvas draws its round or square cap there. */
function dotCap(q: Pt, dir: Pt, r: number, cap: StrokeCap): Cubic[] | null {
  if (cap === 'round') return arcCubics(q, r, 0, 2 * Math.PI)
  if (cap !== 'square') return null
  const n = mul(leftOf(dir), r)
  const t = mul(dir, r)
  const pts = [add(add(q, n), t), add(sub(q, n), t), sub(sub(q, n), t), sub(add(q, n), t)]
  const shape = pts.map((p, i) => seg(p, pts[(i + 1) % 4]))
  const path = pathOfCubics(shape, true)
  if (path.clockwise !== BAND_CW) path.reverse()
  return cubicsOf(path)
}

const curveCount = (it: paper.PathItem) => paths(it).reduce((n, p) => n + p.curves.length, 0)

/** a ∪ b, checked: Paper.js now and then traces a union wrong where edges meet at a point or run along each other (a
 *  part lost, or a stray contour across the gap). Bigger unions are checked at points spread over their box against
 *  the operands, and done again with b moved a ten-thousandth of a unit if they disagree. */
function checkedUnite(a: paper.PathItem, b: paper.PathItem): paper.PathItem {
  const u = a.unite(b, { insert: false })
  if (curveCount(a) + curveCount(b) < 24) return u
  const box = a.bounds.unite(b.bounds)
  const pts: paper.Point[] = []
  for (let i = 0; i < 160; i++) pts.push(new paper.Point(box.x + box.width * ((i * 0.6180339887) % 1), box.y + box.height * ((i * 0.7548776662 + 0.5) % 1)))
  const wrong = (w: paper.PathItem) =>
    pts.filter((q) => w.contains(q) !== (a.contains(q) || b.contains(q)) && w.getNearestPoint(q).getDistance(q) > 0.05).length
  let best = u
  let worst = wrong(u)
  for (const [dx, dy] of [[1e-4, 7e-5], [-6e-5, 1.1e-4], [1.3e-4, -9e-5]]) {
    if (!worst) break
    const moved = b.clone({ insert: false }) as paper.PathItem
    moved.translate(new paper.Point(dx, dy))
    const v = a.unite(moved, { insert: false })
    const n = wrong(v)
    if (n < worst) (best = v), (worst = n)
  }
  return best
}

/** A path's stroke as a filled outline (SVG path data, non-zero), as Leafer draws it with these settings. */
export function outlineStroke(d: string, o: StrokeOptions): string {
  if (!(o.width > 0) || !d.trim()) return ''
  const align = o.align ?? 'center'
  const base = align === 'center' ? o.width / 2 : o.width
  const widths = o.widths?.length ? o.widths : null
  // The largest half-width (a variable width's widest).
  const r = widths ? base * Math.max(widestOf(widths), 1e-3) : base
  const style: StrokeStyle = { join: o.join ?? 'miter', cap: o.cap ?? 'none', miterLimit: o.miterLimit ?? 10 }
  const parts: StrokeParts = { bands: [], extra: [] }
  const dash = o.dash?.length && o.dash.every((x) => x >= 0) && o.dash.some((x) => x > 0) ? o.dash : null
  for (const c of parse(d)) {
    const p = toPaper(c)
    if (!p.curves.length) continue
    // The half-width along this contour (never quite nothing, so the outline stays one piece where it narrows to a point).
    const total = widths ? new Measure(cubicsOf(p)).total : 0
    const R = widths ? (s: number) => Math.max(base * widthAt(widths, total > 0 ? s / total : 0), base * 1e-3, 1e-4) : undefined
    if (p.length < 1e-9) {
      const dotted = dotCap({ x: c.nodes[0].x, y: c.nodes[0].y }, { x: 1, y: 0 }, R ? R(0) : r, style.cap)
      if (dotted) parts.bands.push([dotted])
      continue
    }
    if (!dash) {
      strokeContour(cubicsOf(p), p.closed, r, style, parts, R)
      continue
    }
    for (const piece of dashPieces(cubicsOf(p), dash, o.dashOffset ?? 0)) {
      if (piece.vs.some((v) => hull(v) > 1e-9)) strokeContour(piece.vs, false, r, style, parts, R, piece.from)
      else {
        const dotted = dotCap(piece.at, piece.dir, R ? R(piece.from) : r, style.cap)
        if (dotted) parts.bands.push([dotted])
      }
    }
  }
  // Every part resolved on its own (non-zero), then merged in pairs, so each union stays small. (Resolving them all
  // as one compound path loses parts that overlap along a straight edge, such as the square caps of nearby dashes:
  // the Paper.js bug the boolean bench found.)
  const empty = () => new paper.Path({ insert: false })
  const shapes = [...parts.bands, ...parts.extra.map((vs) => [vs])].map((cs) => cs.filter((vs) => vs.length)).filter((cs) => cs.length)
  let level: paper.PathItem[] = shapes.map((cs) =>
    (cs.length === 1 ? pathOfCubics(cs[0], true) : new paper.CompoundPath({ children: cs.map((vs) => pathOfCubics(vs, true)), insert: false, fillRule: 'nonzero' })).unite(empty(), { insert: false }),
  )
  if (!level.length) return ''
  while (level.length > 1) {
    const up: paper.PathItem[] = []
    for (let i = 0; i < level.length; i += 2) up.push(level[i + 1] ? checkedUnite(level[i], level[i + 1]) : level[i])
    level = up
  }
  let acc = level[0]
  if (align !== 'center') {
    // The fill (open parts closed), its crossings resolved first.
    const fillArea = new paper.CompoundPath({ pathData: d, insert: false })
    for (const q of paths(fillArea)) q.closed = true
    const area = (fillArea as unknown as { resolveCrossings(): { reorient(nonZero: boolean, clockwise: boolean): paper.PathItem } }).resolveCrossings().reorient(!o.evenOdd, true)
    acc = align === 'inside' ? acc.intersect(area, { insert: false }) : acc.subtract(area, { insert: false })
  }
  return acc.pathData
}

// -- along a path (text on a path) --------------------------------------------------------------------------------

/** A path's length (all its contours, one after another). */
export function pathLength(d: string): number {
  return d.trim() ? new paper.CompoundPath({ pathData: d, insert: false }).length : 0
}

/** Points and directions (radians) at lengths along a path, its contours taken one after another (a closed path's
 *  lengths go round; past the ends of an open one: null). */
export function framesAlong(d: string, at: number[]): ({ x: number; y: number; angle: number } | null)[] {
  const ps = d.trim() ? paths(new paper.CompoundPath({ pathData: d, insert: false })).filter((p) => p.length > 0) : []
  const total = ps.reduce((s, p) => s + p.length, 0)
  const closed = ps.length > 0 && ps.every((p) => p.closed)
  return at.map((s) => {
    if (!total) return null
    if (closed) s = ((s % total) + total) % total
    else if (s < -1e-9 || s > total + 1e-9) return null
    for (const p of ps) {
      if (s <= p.length + 1e-9) {
        const loc = p.getLocationAt(Math.max(0, Math.min(p.length, s)))
        if (!loc) return null
        return { x: loc.point.x, y: loc.point.y, angle: Math.atan2(loc.tangent.y, loc.tangent.x) }
      }
      s -= p.length
    }
    return null
  })
}

// -- width points (variable width strokes) ---------------------------------------------------------------------------

/** Where on a path a point is nearest: the contour (as parse() counts them), the share of that contour's length there
 *  (a width point's `t`), the point and how far it is. */
export function along(d: string, p: Pt): { contour: number; t: number; point: Pt; dist: number } | null {
  let best: { contour: number; t: number; point: Pt; dist: number } | null = null
  const pt = new paper.Point(p.x, p.y)
  parse(d).forEach((c, ci) => {
    if (c.nodes.length < 2) return
    const path = toPaper(c)
    if (!(path.length > 0)) return
    const loc = path.getNearestLocation(pt)
    if (!loc) return
    const dist = loc.point.getDistance(pt)
    if (!best || dist < best.dist) best = { contour: ci, t: Math.max(0, Math.min(1, loc.offset / path.length)), point: { x: loc.point.x, y: loc.point.y }, dist }
  })
  return best
}

/** The point at a share `t` of a contour's length, and the unit direction to its left there (where a width point's
 *  handles go). */
export function frameAt(d: string, contour: number, t: number): { x: number; y: number; nx: number; ny: number } | null {
  const c = parse(d)[contour]
  if (!c || c.nodes.length < 2) return null
  const path = toPaper(c)
  if (!(path.length > 0)) return null
  const loc = path.getLocationAt(Math.max(0, Math.min(1, t)) * path.length)
  if (!loc) return null
  const n = leftOf(unit({ x: loc.tangent.x, y: loc.tangent.y }))
  return { x: loc.point.x, y: loc.point.y, nx: n.x, ny: n.y }
}

/** A width profile run the other way along the path. */
export const flipWidths = (ws: WidthPoint[]): WidthPoint[] => ws.map((p) => ({ t: +(1 - p.t).toFixed(4), w: p.w })).sort((a, b) => a.t - b.t)

/** A path reversed (each contour run the other way). */
export function reversePath(d: string): string {
  return toPathData(
    parse(d).map((c) => {
      const p = toPaper(c)
      p.reverse()
      return fromPaper(p)
    }),
  )
}

// -- art along a path (brushes, phase 2 step 11) ----------------------------------------------------------------------

/** A contour sampled at even lengths: its points and the unit direction to their left (y down), for bending art
 *  along it. */
export interface Spine {
  closed: boolean
  length: number
  /** The length between samples. */
  step: number
  xs: Float64Array
  ys: Float64Array
  nx: Float64Array
  ny: Float64Array
}

/** Each contour of a path (with a length) sampled at most `maxStep` apart (at most 20,000 samples a contour). */
export function spines(d: string, maxStep = 1): Spine[] {
  if (!d.trim()) return []
  return parse(d)
    .filter((c) => c.nodes.length > 1)
    .map((c) => {
      const p = toPaper(c)
      const length = p.length
      if (!(length > 1e-9)) return null
      const n = Math.max(8, Math.min(20000, Math.ceil(length / maxStep)))
      const step = length / n
      const xs = new Float64Array(n + 1)
      const ys = new Float64Array(n + 1)
      const nx = new Float64Array(n + 1)
      const ny = new Float64Array(n + 1)
      // Walk the curves once (getLocationAt from the start each time would be quadratic).
      let at = 0
      let base = 0
      const curves = p.curves
      for (let i = 0; i <= n; i++) {
        const s = Math.min(length, i * step)
        while (at < curves.length - 1 && s > base + curves[at].length) base += curves[at++].length
        const cv = curves[at]
        const t = cv.getTimeAt(Math.max(0, Math.min(cv.length, s - base))) ?? (s - base > cv.length / 2 ? 1 : 0)
        const pt = cv.getPointAtTime(t)
        let tan = cv.getTangentAtTime(t)
        if (!tan || !(tan.length > 0)) tan = cv.point2.subtract(cv.point1).normalize()
        xs[i] = pt.x
        ys[i] = pt.y
        // Left of the direction, y down: (ty, -tx).
        nx[i] = tan.y
        ny[i] = -tan.x
      }
      return { closed: c.closed, length, step, xs, ys, nx, ny } as Spine
    })
    .filter((s): s is Spine => !!s)
}

/** The point and left direction at length `s` along a spine (a closed one goes round; an open one runs on straight
 *  past its ends). */
export function onSpine(sp: Spine, s: number): { x: number; y: number; nx: number; ny: number } {
  const n = sp.xs.length - 1
  if (sp.closed) s = ((s % sp.length) + sp.length) % sp.length
  const f = s / sp.step
  const i = Math.max(0, Math.min(n - 1, Math.floor(f)))
  const u = f - i
  let nx = sp.nx[i] + (sp.nx[i + 1] - sp.nx[i]) * Math.max(0, Math.min(1, u))
  let ny = sp.ny[i] + (sp.ny[i + 1] - sp.ny[i]) * Math.max(0, Math.min(1, u))
  const l = Math.hypot(nx, ny) || 1
  nx /= l
  ny /= l
  // Past an open end the line goes straight on (along the end's direction: (-ny, nx)).
  return { x: sp.xs[i] + (sp.xs[i + 1] - sp.xs[i]) * u, y: sp.ys[i] + (sp.ys[i + 1] - sp.ys[i]) * u, nx, ny }
}

/** A path as polylines (curves cut until within `tolerance`), contour by contour. */
export function flattenPath(d: string, tolerance = 0.1): { closed: boolean; pts: Pt[] }[] {
  if (!d.trim()) return []
  return parse(d)
    .filter((c) => c.nodes.length > 1)
    .map((c) => {
      const p = toPaper(c)
      p.flatten(Math.max(1e-4, tolerance))
      return { closed: c.closed, pts: p.segments.map((s) => ({ x: s.point.x, y: s.point.y })) }
    })
}

/** A path's area with its crossings resolved and its contours wound the non-zero way (holes the other way), so copies
 *  of it overlap without cancelling out. */
export function nonZero(d: string, evenOdd = false): string {
  if (!d.trim()) return ''
  const item = new paper.CompoundPath({ pathData: d, insert: false, fillRule: evenOdd ? 'evenodd' : 'nonzero' })
  for (const q of paths(item)) q.closed = true
  return (item as unknown as { resolveCrossings(): { reorient(nonZero: boolean, clockwise: boolean): paper.PathItem } }).resolveCrossings().reorient(!evenOdd, true).pathData
}

// -- SVG import (phase 2 step 9) -----------------------------------------------------------------------------------

/** A colour as Paper resolved it: 0-1 channels. */
export interface SvgColor {
  r: number
  g: number
  b: number
  a: number
}
/** A fill or stroke as Paper read it (used when the element it came from isn't known, as in a `<use>` copy). Gradient
 *  points are in the item's own units. */
export type SvgPaintSpec =
  | { kind: 'solid'; color: SvgColor }
  | { kind: 'gradient'; radial: boolean; stops: { offset: number; color: SvgColor }[]; origin: Pt; destination: Pt; highlight: Pt | null }
export interface SvgStyle {
  fill: SvgPaintSpec | null
  stroke: SvgPaintSpec | null
  strokeWidth: number
  cap: 'butt' | 'round' | 'square'
  join: 'miter' | 'round' | 'bevel'
  miterLimit: number
  dash: number[]
  dashOffset: number
  evenOdd: boolean
}
interface SvgBase {
  /** The item's own matrix (relative to its parent). */
  m: Matrix
  /** The element it came from (null for copies made by `<use>`). */
  el: Element | null
  name: string
  visible: boolean
  opacity: number
  blend: string
  /** A clip path: hides what is outside it in its group. */
  clip: boolean
}
export type SvgNode =
  | (SvgBase & { kind: 'path'; d: string; style: SvgStyle })
  | (SvgBase & { kind: 'group'; children: SvgNode[] })
  | (SvgBase & { kind: 'image' | 'text' })

const toMatrix = (m: paper.Matrix): Matrix => ({ a: m.a, b: m.b, c: m.c, d: m.d, e: m.tx, f: m.ty })

function svgColor(c: paper.Color): SvgColor {
  const rgb = c.type === 'rgb' ? c : c.convert('rgb')
  return { r: rgb.red, g: rgb.green, b: rgb.blue, a: c.alpha ?? 1 }
}

function svgPaintSpec(c: paper.Color | null): SvgPaintSpec | null {
  if (!c) return null
  if (c.type !== 'gradient') return { kind: 'solid', color: svgColor(c) }
  const pt = (p: paper.Point | null) => (p ? { x: p.x, y: p.y } : null)
  return {
    kind: 'gradient',
    radial: !!c.gradient.radial,
    stops: c.gradient.stops.map((s) => ({ offset: s.offset ?? 0, color: svgColor(s.color) })),
    origin: pt((c as unknown as { origin: paper.Point }).origin)!,
    destination: pt((c as unknown as { destination: paper.Point }).destination)!,
    highlight: pt(c.highlight),
  }
}

/** An SVG document → a tree of paths and groups, each with its own matrix, read by Paper.js (shapes become paths,
 *  `<use>` and symbols are copied in, clip paths become a clip child of their group). `root` must be in the page (so
 *  styles from `<style>` and inheritance can be computed). Paper's own clip for the viewBox is left out. */
export function importSVG(root: SVGSVGElement): SvgNode | null {
  const els = new Map<paper.Item, Element>()
  const item = paper.project.importSVG(root, {
    insert: false,
    applyMatrix: false,
    onImport: (el: Element, it: paper.Item) => {
      els.set(it, el)
      return it
    },
  } as never) as paper.Item | null
  if (!item) return null
  // The clip Paper adds for the root viewBox (the artboard bounds the drawing anyway).
  const vb = item.children?.find((c) => c.clipMask && c instanceof paper.Shape && !els.has(c))
  vb?.remove()

  const walk = (it: paper.Item): SvgNode | null => {
    const base: SvgBase = {
      m: toMatrix(it.matrix),
      el: els.get(it) ?? null,
      name: it.name ?? '',
      visible: it.visible,
      opacity: it.opacity ?? 1,
      blend: it.blendMode ?? 'normal',
      clip: !!it.clipMask,
    }
    if (it instanceof paper.SymbolItem) {
      const def = it.definition.item
      const inner = walk(def)
      if (!inner) return null
      return { ...base, kind: 'group', children: [inner] }
    }
    if (it instanceof paper.Shape) {
      const p = it.toPath(false)
      const inner = walk(p)
      return inner && { ...inner, el: base.el, name: base.name, clip: base.clip }
    }
    if (it instanceof paper.Path || it instanceof paper.CompoundPath) {
      const d = (it as paper.PathItem).pathData
      if (!d) return null
      const s = it.style
      return {
        ...base,
        kind: 'path',
        d,
        style: {
          fill: svgPaintSpec(s.fillColor),
          stroke: svgPaintSpec(s.strokeColor),
          strokeWidth: s.strokeWidth ?? 1,
          cap: (s.strokeCap as SvgStyle['cap']) ?? 'butt',
          join: (s.strokeJoin as SvgStyle['join']) ?? 'miter',
          miterLimit: s.miterLimit ?? 4,
          dash: s.dashArray ?? [],
          dashOffset: s.dashOffset ?? 0,
          evenOdd: s.fillRule === 'evenodd',
        },
      }
    }
    if (it instanceof paper.Raster) return { ...base, kind: 'image' }
    if (it instanceof paper.TextItem) return { ...base, kind: 'text' }
    if (it instanceof paper.Group) {
      const children = it.children.map(walk).filter((c): c is SvgNode => !!c)
      // Paper clips a group by its clip child wherever it is; it goes first (a mask hides what is above it).
      const at = children.findIndex((c) => c.clip)
      if (at > 0) children.unshift(...children.splice(at, 1))
      return { ...base, kind: 'group', children }
    }
    return null
  }
  return walk(item)
}
