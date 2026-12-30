/** Variable width strokes in a vector card (docs/leafer-migration.md, phase 2 step 6). A path's width points are kept
 *  in `data.widths` (geometry.WidthPoint: a share of each contour's length and a share of the stroke width; every
 *  contour of the path follows the same profile). Its stroke is then drawn as a filled outline worked out by
 *  geometry.outlineStroke with those widths (also its joins, caps, dash and alignment; arrowheads are left off),
 *  filled with the stroke's own paint:
 *  - Leafer has a hook for that: a path whose data has `__pathForStroke` has its stroke drawn by `Paint.fillStroke`,
 *    which Leafer leaves empty. This file fills it in, gives Path data that flag (and a wider `__maxStrokeWidth`, for
 *    the bounds) when the path has width points, and hit tests the stroke against the outline. The paint's canvas
 *    style is the stroke's (a gradient stays where the stroke has it).
 *  - toSVG writes the same outline as a filled path, and Outline stroke uses it.
 *  - Width profiles: the built-in ones and those saved here (kept in this browser), picked from the Stroke row.
 *  - The width tool (Shift+W in an open card) adds, drags and removes width points on the path under the pointer:
 *    press on the path to add a point (and drag its width), drag a point's handles to change its width, its middle to
 *    slide it along, Alt+click or Delete to remove it. Each gesture is one undo step. */
import { create } from 'zustand'
import { Paint, PathData, PaintImage, UIData, Path as LeaferPath, type Group, type IUI, type Path, type PointerEvent } from 'leafer-editor'
import type { History } from '../history'
import { brushOf, brushOutline, brushReach } from './brushes'
import * as G from './geometry'
import { pathString } from './shapes'

export type WidthPoint = G.WidthPoint

/** A path's width points (null: an even stroke). */
export function widthsOf(u: IUI | null | undefined): WidthPoint[] | null {
  const w = u?.data?.widths
  return Array.isArray(w) && w.length ? (w as WidthPoint[]) : null
}

const tidy = (ws: WidthPoint[]) =>
  [...ws].map((p) => ({ t: +Math.max(0, Math.min(1, p.t)).toFixed(4), w: +Math.max(0, p.w).toFixed(4) })).sort((a, b) => a.t - b.t)

/** Give a path these width points (none: an even stroke again). */
export function setWidths(p: Path, ws: WidthPoint[] | null) {
  const { widths: _w, ...data } = (p.data ?? {}) as Record<string, unknown>
  p.data = (ws?.length ? { ...data, widths: tidy(ws) } : data) as never
  p.forceUpdate('stroke')
  p.forceRender()
}

// -- profiles -------------------------------------------------------------------------------------------------------

export interface WidthProfile {
  name: string
  points: WidthPoint[]
}

export const BUILT_IN_PROFILES: WidthProfile[] = [
  { name: 'Uniform', points: [] },
  { name: 'Taper end', points: [{ t: 0, w: 1 }, { t: 1, w: 0 }] },
  { name: 'Taper start', points: [{ t: 0, w: 0 }, { t: 1, w: 1 }] },
  { name: 'Taper both', points: [{ t: 0, w: 0 }, { t: 0.5, w: 1 }, { t: 1, w: 0 }] },
  { name: 'Bulge', points: [{ t: 0, w: 0.35 }, { t: 0.5, w: 1.6 }, { t: 1, w: 0.35 }] },
  { name: 'Pinch', points: [{ t: 0, w: 1.4 }, { t: 0.5, w: 0.25 }, { t: 1, w: 1.4 }] },
  { name: 'Brush', points: [{ t: 0, w: 0.1 }, { t: 0.15, w: 1 }, { t: 0.7, w: 0.8 }, { t: 1, w: 0 }] },
  { name: 'Leaf', points: [{ t: 0, w: 0 }, { t: 0.35, w: 1.5 }, { t: 1, w: 0 }] },
]

const PROFILES_KEY = 'artex.vector.widthProfiles'

function loadProfiles(): WidthProfile[] {
  try {
    const v = JSON.parse(localStorage.getItem(PROFILES_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((p) => p && typeof p.name === 'string' && Array.isArray(p.points)) : []
  } catch {
    return []
  }
}

/** Width profiles saved in this browser. */
export const useProfiles = create<{ saved: WidthProfile[] }>(() => ({ saved: loadProfiles() }))

function storeProfiles(saved: WidthProfile[]) {
  useProfiles.setState({ saved })
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(saved))
  } catch {
    /* kept for this session only */
  }
}

/** Save a profile under a name (one of that name is replaced). */
export function saveProfile(name: string, points: WidthPoint[]) {
  const n = name.trim()
  if (!n || !points.length) return
  storeProfiles([...useProfiles.getState().saved.filter((p) => p.name !== n), { name: n, points: tidy(points) }])
}

export function deleteProfile(name: string) {
  storeProfiles(useProfiles.getState().saved.filter((p) => p.name !== name))
}

const sameProfile = (a: WidthPoint[], b: WidthPoint[]) => JSON.stringify(tidy(a)) === JSON.stringify(tidy(b))

/** The profile these width points are (null: none, they are the path's own). */
export function profileOf(ws: WidthPoint[] | null): WidthProfile | null {
  const pts = ws ?? []
  return [...BUILT_IN_PROFILES, ...useProfiles.getState().saved].find((p) => sameProfile(p.points, pts)) ?? null
}

// -- the outline ------------------------------------------------------------------------------------------------------

interface Outline {
  key: string
  d: string
  path: Path2D
}
const outlines = new WeakMap<object, Outline>()

/** Whether a path's stroke is drawn as an outline of its own: it has width points or a brush (brushes.ts). */
export const drawnAsOutline = (p: IUI | null | undefined) => !!widthsOf(p) || !!brushOf(p)

/** The outline a path's variable width or brushed stroke is drawn as (its own coordinates), or null. */
export function widthOutline(p: Path): { d: string; path: Path2D } | null {
  const ws = widthsOf(p)
  const brush = brushOf(p)
  const width = (p.strokeWidth as number) ?? 1
  if ((!ws && !brush) || !(width > 0)) return null
  const d = pathString(p)
  if (brush) {
    const key = d + width + JSON.stringify(ws) + JSON.stringify(brush)
    let out = outlines.get(p)
    if (out?.key !== key) {
      let od = ''
      try {
        od = brushOutline(d, brush, width, ws)
      } catch {
        /* drawn as nothing */
      }
      out = { key, d: od, path: new Path2D(od) }
      outlines.set(p, out)
    }
    return out
  }
  const o = {
    width,
    join: (p.strokeJoin ?? 'miter') as G.StrokeJoin,
    cap: (p.strokeCap ?? 'none') as G.StrokeCap,
    miterLimit: (p.miterLimit as number | undefined) ?? 10,
    dash: p.dashPattern as number[] | undefined,
    dashOffset: p.dashOffset as number | undefined,
    align: (p.strokeAlign ?? 'center') as 'center' | 'inside' | 'outside',
    evenOdd: p.windingRule === 'evenodd',
    widths: ws ?? undefined,
  }
  const key = d + JSON.stringify(o)
  let out = outlines.get(p)
  if (out?.key !== key) {
    let od = ''
    try {
      od = G.outlineStroke(d, o)
    } catch {
      /* drawn as nothing */
    }
    out = { key, d: od, path: new Path2D(od) }
    outlines.set(p, out)
  }
  return out
}

// -- Leafer: the stroke drawn as its outline --------------------------------------------------------------------------

type Data = { data?: { vector?: unknown; widths?: unknown; brush?: unknown }; __leaf: IUI }
const varies = (d: Data) => !!d.data?.vector && ((Array.isArray(d.data.widths) && d.data.widths.length > 0) || !!brushOf(d as never))

{
  const proto = PathData.prototype as unknown as object
  const base = Object.getOwnPropertyDescriptor(UIData.prototype, '__maxStrokeWidth')?.get
  Object.defineProperty(proto, '__pathForStroke', {
    configurable: true,
    get(this: Data) {
      return varies(this)
    },
  })
  if (base)
    Object.defineProperty(proto, '__maxStrokeWidth', {
      configurable: true,
      get(this: Data) {
        const w = base.call(this) as number
        if (!varies(this)) return w
        const ws = Array.isArray(this.data!.widths) ? (this.data!.widths as WidthPoint[]) : []
        const brush = brushOf(this as never)
        return w * G.widestOf(ws) * (brush ? brushReach(brush) : 1)
      },
    })

  type Canvas = { fillStyle: unknown; fill(path: Path2D, rule?: string): void; saveBlendMode(m: string): void; restoreBlendMode(): void }
  type LeafPaint = { style?: unknown; image?: unknown; originPaint?: { blendMode?: string } }
  ;(Paint as unknown as Record<string, unknown>).fillStroke = (stroke: string | LeafPaint[], ui: Path, canvas: Canvas, options: unknown) => {
    const o = widthOutline(ui)
    if (!o?.d) return
    if (typeof stroke === 'string') {
      canvas.fillStyle = stroke
      canvas.fill(o.path, 'nonzero')
      return
    }
    for (const item of stroke) {
      if (item.image && (PaintImage as unknown as { checkImage(...a: unknown[]): boolean }).checkImage(item, false, ui, canvas, options)) continue
      if (!item.style) continue
      canvas.fillStyle = item.style
      const blend = item.originPaint?.blendMode
      if (blend) canvas.saveBlendMode(blend)
      canvas.fill(o.path, 'nonzero')
      if (blend) canvas.restoreBlendMode()
    }
  }

  // Bounds: how far the outline reaches past the path's box (Leafer's own guess pads miter joins by ten half-widths,
  // which would grow the artboard on save).
  const leaf = LeaferPath.prototype as unknown as {
    __hitStroke(inner: { x: number; y: number; radiusX: number }, w: number): boolean
    __updateStrokeSpread(): number
  }
  const spreadOf = leaf.__updateStrokeSpread
  leaf.__updateStrokeSpread = function (this: Path) {
    if (!varies(this.__ as unknown as Data)) return spreadOf.call(this)
    const o = widthOutline(this)
    const b = o?.d ? G.bounds(G.parse(o.d)) : null
    const box = this.__layout.boxBounds
    const spread = b ? Math.max(0, box.x - b.x, box.y - b.y, b.x + b.width - box.x - box.width, b.y + b.height - box.y - box.height) : 0
    this.__layout.strokeBoxSpread = spread
    return spread
  }

  // Hit testing: the outline (with the pointer's radius), not a stroke as wide as the widest point.
  const hitStroke = leaf.__hitStroke
  let probe: CanvasRenderingContext2D | null = null
  leaf.__hitStroke = function (this: Path, inner, w) {
    if (!varies(this.__ as unknown as Data)) return hitStroke.call(this, inner, w)
    const o = widthOutline(this)
    if (!o?.d) return false
    probe ??= document.createElement('canvas').getContext('2d')
    if (!probe) return hitStroke.call(this, inner, w)
    if (probe.isPointInPath(o.path, inner.x, inner.y)) return true
    probe.lineWidth = Math.max(inner.radiusX * 2, 1e-3)
    return probe.isPointInStroke(o.path, inner.x, inner.y)
  }
}

/** After an undo puts width points or a brush back (a data change Leafer doesn't watch), the bounds and the drawing catch up. */
const seen = new WeakMap<object, string>()
export function refreshWidths(root: IUI) {
  const walk = (u: IUI) => {
    if (u.tag === 'Path' && u.data?.vector) {
      const k = JSON.stringify(u.data.widths ?? null) + JSON.stringify(u.data.brush ?? null)
      const before = seen.get(u)
      seen.set(u, k)
      if (before !== undefined && before !== k) {
        u.forceUpdate('stroke')
        u.forceRender()
      }
    }
    for (const c of u.children ?? []) walk(c)
  }
  walk(root)
}

// -- the width tool -------------------------------------------------------------------------------------------------

/** What the overlay draws: the path under the pointer (or being changed) with its width points, the point being
 *  dragged or last touched, and where a press would add one. */
export const useWidthTool = create<{ path: Path | null; active: number | null; ghost: { contour: number; t: number } | null }>(() => ({
  path: null,
  active: null,
  ghost: null,
}))

export interface WidthHost {
  history: History
  doc: () => Group | null
  changed: () => void
}

/** Screen pixels a handle or the path can be picked from. */
const PICK = 8

type Drag = { path: Path; index: number; part: 'width' | 'slide'; before: ReturnType<History['snapshot']>; moved: boolean }

/** A width point's three handles in the path's own coordinates: the middle on the path, the two edges. */
export function handlesOf(p: Path, contour: number, w: WidthPoint) {
  const f = G.frameAt(pathString(p), contour, w.t)
  if (!f) return null
  const half = (((p.strokeWidth as number) ?? 1) / 2) * w.w
  return { mid: { x: f.x, y: f.y }, a: { x: f.x + f.nx * half, y: f.y + f.ny * half }, b: { x: f.x - f.nx * half, y: f.y - f.ny * half }, n: { x: f.nx, y: f.ny } }
}

export const contoursOf = (p: Path) => G.parse(pathString(p)).length

export class WidthTool {
  private drag: Drag | null = null

  constructor(private host: WidthHost) {}

  get busy() {
    return !!this.drag
  }

  /** The tool was picked or put down: nothing shown, nothing held. */
  reset() {
    this.drag = null
    useWidthTool.setState({ path: null, active: null, ghost: null })
  }

  /** Stroked vector paths in the doc that can be seen (at any depth: groups and boolean operands too). */
  private paths(): Path[] {
    const doc = this.host.doc()
    const out: Path[] = []
    const walk = (u: IUI) => {
      if (u.visible === false || u.locked) return
      if (u.tag === 'Path' && u.data?.vector && !u.data?.boolResult && ((u.strokeWidth as number) ?? 1) > 0 && u.stroke) out.push(u as Path)
      if (u.tag === 'Group' && !u.data?.repCopies && !u.data?.tpGlyphs) for (const c of u.children ?? []) walk(c)
    }
    for (const c of doc?.children ?? []) walk(c)
    return out
  }

  /** Path units per screen pixel. */
  private px(p: Path) {
    const m = p.worldTransform
    return 1 / (Math.hypot(m.a, m.b) || 1)
  }

  /** What is under a world point: a handle of a width point of the shown path, or the nearest stroked path. */
  private at(world: { x: number; y: number }) {
    const shown = useWidthTool.getState().path
    if (shown?.parent) {
      const q = shown.getInnerPoint(world)
      const tol = PICK * this.px(shown)
      const ws = widthsOf(shown) ?? []
      let best: { index: number; part: 'width' | 'slide'; d: number } | null = null
      for (let c = 0; c < contoursOf(shown); c++)
        ws.forEach((w, index) => {
          const h = handlesOf(shown, c, w)
          if (!h) return
          for (const [pt, part] of [[h.mid, 'slide'], [h.a, 'width'], [h.b, 'width']] as const) {
            const d = Math.hypot(q.x - pt.x, q.y - pt.y)
            if (d <= tol && (!best || d < best.d)) best = { index, part, d }
          }
        })
      if (best) return { path: shown, ...(best as { index: number; part: 'width' | 'slide' }) }
    }
    let near: { path: Path; contour: number; t: number; d: number } | null = null
    for (const p of this.paths()) {
      const q = p.getInnerPoint(world)
      const hit = G.along(pathString(p), q)
      if (!hit) continue
      const px = this.px(p)
      const reach = PICK * px + ((p.strokeWidth as number) ?? 1) / 2
      const d = hit.dist / px
      if (hit.dist <= reach && (!near || d < near.d)) near = { path: p, contour: hit.contour, t: hit.t, d }
    }
    return near ? { path: near.path, contour: near.contour, t: near.t } : null
  }

  move(e: PointerEvent) {
    const w = { x: e.x, y: e.y }
    const g = this.drag
    if (g) {
      const p = g.path
      const q = p.getInnerPoint(w)
      const ws = [...(widthsOf(p) ?? [])]
      const pt = ws[g.index]
      if (!pt) return
      if (g.part === 'width') {
        // The distance from the path at the point, across it, over half the stroke width.
        const contour = this.contourNear(p, q, pt.t)
        const h = handlesOf(p, contour, pt)
        if (!h) return
        const half = ((p.strokeWidth as number) ?? 1) / 2 || 1
        ws[g.index] = { ...pt, w: +Math.min(50, Math.abs((q.x - h.mid.x) * h.n.x + (q.y - h.mid.y) * h.n.y) / half).toFixed(3) }
      } else {
        const hit = G.along(pathString(p), q)
        if (!hit) return
        ws[g.index] = { ...pt, t: +hit.t.toFixed(4) }
      }
      g.moved = true
      setWidths(p, ws)
      // (Sorting may have moved it.)
      const now = widthsOf(p) ?? []
      g.index = Math.max(0, now.findIndex((x) => x.t === +ws[g.index].t.toFixed(4) && x.w === +ws[g.index].w.toFixed(4)))
      useWidthTool.setState({ path: p, active: g.index, ghost: null })
      this.host.changed()
      return
    }
    const hit = this.at(w)
    if (!hit) return useWidthTool.setState({ ghost: null, ...(useWidthTool.getState().active === null ? { path: null } : {}) })
    if ('index' in hit) return useWidthTool.setState({ path: hit.path, ghost: null })
    useWidthTool.setState({ path: hit.path, ghost: { contour: hit.contour, t: hit.t }, ...(hit.path !== useWidthTool.getState().path ? { active: null } : {}) })
  }

  /** The contour of `p` whose point at `t` is nearest `q` (each contour has the profile's points). */
  private contourNear(p: Path, q: G.Pt, t: number) {
    let best = 0
    let bd = Infinity
    for (let c = 0; c < contoursOf(p); c++) {
      const f = G.frameAt(pathString(p), c, t)
      if (!f) continue
      const d = Math.hypot(q.x - f.x, q.y - f.y)
      if (d < bd) (bd = d), (best = c)
    }
    return best
  }

  down(e: PointerEvent) {
    const hit = this.at({ x: e.x, y: e.y })
    if (!hit) {
      useWidthTool.setState({ path: null, active: null, ghost: null })
      return
    }
    const p = hit.path
    const before = this.host.history.snapshot([p])
    if ('index' in hit) {
      if (e.altKey) {
        this.drag = null
        this.removeAt(p, hit.index, before)
        return
      }
      this.drag = { path: p, index: hit.index, part: hit.part, before, moved: false }
      useWidthTool.setState({ path: p, active: hit.index, ghost: null })
      return
    }
    if (e.altKey) return
    // A new point where the press is, as wide as the stroke is there; a path's first one also pins its ends.
    const ws = widthsOf(p) ?? []
    const w = +G.widthAt(ws, hit.t).toFixed(3)
    const add: WidthPoint = { t: +hit.t.toFixed(4), w }
    const list = ws.length ? [...ws, add] : [{ t: 0, w: 1 }, add, { t: 1, w: 1 }]
    setWidths(p, list)
    const index = (widthsOf(p) ?? []).findIndex((x) => x.t === add.t && x.w === add.w)
    this.drag = { path: p, index, part: 'width', before, moved: true }
    useWidthTool.setState({ path: p, active: index, ghost: null })
    this.host.changed()
  }

  up() {
    const g = this.drag
    this.drag = null
    if (g?.moved) this.host.history.commit(g.before)
    this.host.changed()
  }

  private removeAt(p: Path, index: number, before = this.host.history.snapshot([p])) {
    const ws = [...(widthsOf(p) ?? [])]
    ws.splice(index, 1)
    // The ends a first point pinned go with the last point in between.
    const even = ws.every((x) => Math.abs(x.w - 1) < 1e-6)
    setWidths(p, even ? null : ws)
    this.host.history.commit(before)
    useWidthTool.setState({ path: p, active: null })
    this.host.changed()
  }

  /** Delete or Backspace: the point last touched goes. True when used. */
  key(e: KeyboardEvent): boolean {
    const { path, active } = useWidthTool.getState()
    if ((e.key === 'Delete' || e.key === 'Backspace') && path && active !== null && widthsOf(path)?.[active]) {
      this.removeAt(path, active)
      return true
    }
    return false
  }
}
