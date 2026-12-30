/** Snapping in an open vector card (docs/leafer-migration.md, phase 2 step 7), all in doc units:
 *  - points: a dragged point, a pen click or a shape's corner goes onto a path point near it;
 *  - smart guides: moved items line their edges and centres up with other items' and the artboard's, and the lines
 *    they lined up on are drawn (VectorOverlay);
 *  - pixel grid: what is moved or drawn lands on whole doc units.
 *  Near means within 6 screen pixels. Each kind can be turned off (the toolbar's magnet menu; kept in this browser). */
import { create } from 'zustand'
import type { Group, IUI, Path } from 'leafer-editor'
import { isBoolGroup, resultOf } from './booleans'
import * as G from './geometry'
import { pathString } from './shapes'
import { isPlainGroup, itemBox, maskOf, type Box } from './structure'

export interface Guide {
  x1: number
  y1: number
  x2: number
  y2: number
}

interface Settings {
  points: boolean
  guides: boolean
  pixel: boolean
}

const KEY = 'studio.vector.snap'
function load(): Settings {
  try {
    return { points: true, guides: true, pixel: false, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return { points: true, guides: true, pixel: false }
  }
}

/** The settings, and the guides (doc units) and snapped point to draw now. */
export const useSnap = create<Settings & { lines: Guide[]; at: G.Pt | null }>(() => ({ ...load(), lines: [], at: null }))

export function setSnap(s: Partial<Settings>) {
  useSnap.setState(s)
  const { points, guides, pixel } = useSnap.getState()
  try {
    localStorage.setItem(KEY, JSON.stringify({ points, guides, pixel }))
  } catch {
    /* storage unavailable */
  }
}

export const clearGuides = () => {
  const s = useSnap.getState()
  if (s.lines.length || s.at) useSnap.setState({ lines: [], at: null })
}

/** Snap distance in doc units: 6 screen pixels. */
export const tolerance = (doc: Group) => 6 / (Math.hypot(doc.worldTransform.a, doc.worldTransform.b) || 1)

/** Where a point in `ui`'s own units is in the doc, and back. */
export const toDoc = (doc: Group, ui: IUI, p: G.Pt) => doc.getInnerPoint(ui.getWorldPoint(p))
export const fromDoc = (doc: Group, ui: IUI, p: G.Pt) => ui.getInnerPoint(doc.getWorldPoint(p))

/** Every drawn path of a doc with its matrix to the doc (boolean groups: their result; masks count). */
function drawnPaths(doc: Group): { p: Path; m: G.Matrix }[] {
  const out: { p: Path; m: G.Matrix }[] = []
  const walk = (u: IUI, m: G.Matrix) => {
    if (u.visible === false) return
    const mu = G.multiply(m, u.localTransform)
    if (isBoolGroup(u)) {
      const r = resultOf(u)
      if (r) out.push({ p: r, m: G.multiply(mu, r.localTransform) })
    } else if (isPlainGroup(u)) u.children.forEach((c) => walk(c, mu))
    else if (u.tag === 'Path' && u.data?.vector) out.push({ p: u as Path, m: mu })
  }
  const id = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
  doc.children.forEach((c) => walk(c, id))
  return out
}

/** Path points in the doc to snap to, leaving out a path (the one being edited: it gives its own). */
export function pointsIn(doc: Group, skip?: Path | null): G.Pt[] {
  const out: G.Pt[] = []
  for (const { p, m } of drawnPaths(doc)) {
    if (p === skip) continue
    for (const c of G.parse(pathString(p))) for (const n of c.nodes) out.push({ x: m.a * n.x + m.c * n.y + m.e, y: m.b * n.x + m.d * n.y + m.f })
  }
  return out
}

/** A point snapped onto the nearest of `points` (when points are on), else onto whole units (pixel grid). */
export function snapPoint(doc: Group, p: G.Pt, points: G.Pt[]): G.Pt {
  const s = useSnap.getState()
  if (s.points) {
    const tol = tolerance(doc)
    let best: G.Pt | null = null
    let bd = tol
    for (const q of points) {
      const d = Math.hypot(q.x - p.x, q.y - p.y)
      if (d <= bd) (bd = d), (best = q)
    }
    if (best) {
      useSnap.setState({ at: best, lines: [] })
      return { ...best }
    }
  }
  if (s.at) useSnap.setState({ at: null })
  return s.pixel ? { x: Math.round(p.x), y: Math.round(p.y) } : p
}

/** Boxes of the items a move can line up with: the doc's items (in groups too) that aren't moving, and the artboard. */
export function guideBoxes(doc: Group, moving: IUI[], artboard: Box): Box[] {
  const skip = new Set<IUI>()
  const mark = (u: IUI) => {
    skip.add(u)
    u.children?.forEach(mark)
  }
  moving.forEach(mark)
  const out: Box[] = [artboard]
  const walk = (u: IUI) => {
    if (skip.has(u) || u.visible === false || maskOf(u)) return
    const b = itemBox(u, doc)
    if (b) out.push(b)
    if (isPlainGroup(u)) u.children.forEach(walk)
  }
  doc.children.forEach(walk)
  return out
}

/** A move of box `b` by `d` (doc units), snapped: its left, centre and right (top, middle, bottom) onto the nearest edge
 *  or centre of `others` within the tolerance, then onto whole units (pixel grid). Sets the guides to draw. */
export function snapMove(doc: Group, b: Box, d: G.Pt, others: Box[]): G.Pt {
  const s = useSnap.getState()
  const out = { ...d }
  const lines: Guide[] = []
  if (s.guides) {
    const tol = tolerance(doc)
    for (const axis of ['x', 'y'] as const) {
      const size = axis === 'x' ? 'width' : 'height'
      const mine = [0, 0.5, 1].map((k) => b[axis] + d[axis] + b[size] * k)
      let best: { off: number; at: number } | null = null
      for (const o of others) {
        for (const v of [o[axis], o[axis] + o[size] / 2, o[axis] + o[size]]) {
          for (const m of mine) {
            const off = v - m
            if (Math.abs(off) <= tol && (!best || Math.abs(off) < Math.abs(best.off) - 1e-9)) best = { off, at: v }
          }
        }
      }
      if (!best) continue
      out[axis] += best.off
      // A guide along every edge or centre that lines up now, across the boxes that have it.
      const moved = { ...b, x: b.x + out.x, y: b.y + out.y }
      const vals = [0, 0.5, 1].map((k) => moved[axis] + moved[size] * k)
      for (const v of vals) {
        const hits = others.filter((o) => [o[axis], o[axis] + o[size] / 2, o[axis] + o[size]].some((w) => Math.abs(w - v) < 1e-6))
        if (!hits.length) continue
        const cross = axis === 'x' ? 'y' : 'x'
        const csize = axis === 'x' ? 'height' : 'width'
        const lo = Math.min(moved[cross], ...hits.map((h) => h[cross]))
        const hi = Math.max(moved[cross] + moved[csize], ...hits.map((h) => h[cross] + h[csize]))
        lines.push(axis === 'x' ? { x1: v, y1: lo, x2: v, y2: hi } : { x1: lo, y1: v, x2: hi, y2: v })
      }
    }
  }
  if (s.pixel) {
    if (!lines.some((l) => l.x1 === l.x2)) out.x = Math.round(b.x + out.x) - b.x
    if (!lines.some((l) => l.y1 === l.y2)) out.y = Math.round(b.y + out.y) - b.y
  }
  useSnap.setState({ lines, at: null })
  return out
}
