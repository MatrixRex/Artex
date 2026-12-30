/** Filled areas of a vector path, as Figma fills the regions of a vector network. The paint bucket in the point editor
 *  (pathEditor.ts) turns the fill of one closed area of the path's own outline (geometry.regions: wherever its contours
 *  cross or close off a space) on or off; the outline and its stroke stay as they are.
 *
 *  A path that has been filled this way keeps `data.areas`: a point inside each filled area, as a share of the
 *  outline's box (so a resize, which scales `path`, keeps them in place). Its fill is drawn from those areas together
 *  instead of its whole outline:
 *  - Leafer: Paint.fill and Paint.fills draw over the filled areas and then put the outline back for the stroke, and
 *    the fill is hit tested against the areas.
 *  - SVG export (doc.ts) and booleans (booleans.ts) use filledArea() as the path's fill.
 *  - While points are edited, followAreas() keeps each area filled that was filled before the edit (an area split in
 *    two stays filled on both sides).
 *  A path without `data.areas` fills its whole outline, as before. */
import { Paint, PathConvert, PathDrawer, Path as LeaferPath, type IUI, type Path } from 'leafer-editor'
import * as G from './geometry'
import { SHAPE_FILL } from './nextStyle'
import { pathString } from './shapes'

type Seed = [number, number]

/** A path's filled areas (null: its whole outline is filled). */
export function areasOf(u: IUI | null | undefined): Seed[] | null {
  const a = u?.data?.areas
  return Array.isArray(a) ? (a as Seed[]) : null
}

const hasFill = (p: Path) => !!p.fill && !(Array.isArray(p.fill) && !p.fill.length)

// -- regions --------------------------------------------------------------------------------------------------------

const regionCache = new WeakMap<object, { key: string; rs: G.Region[] }>()

/** The closed areas of a path's outline (an open contour closed by a straight line, as it is filled). */
export function regionsOf(p: Path, d = pathString(p)): G.Region[] {
  const evenOdd = p.windingRule === 'evenodd'
  const key = `${evenOdd}${d}`
  const hit = regionCache.get(p)
  if (hit?.key === key) return hit.rs
  let rs: G.Region[] = []
  try {
    rs = d.trim() ? G.regions([{ d, evenOdd, filled: true }]) : []
  } catch {
    /* no areas */
  }
  regionCache.set(p, { key, rs })
  return rs
}

/** Points kept as shares of the outline's box, and back. */
function boxOf(d: string): G.Rect {
  return G.bounds(G.parse(d)) ?? { x: 0, y: 0, width: 0, height: 0 }
}
const share = (b: G.Rect, q: G.Pt): Seed => [b.width ? +((q.x - b.x) / b.width).toFixed(6) : 0.5, b.height ? +((q.y - b.y) / b.height).toFixed(6) : 0.5]
const unshare = (b: G.Rect, s: Seed): G.Pt => ({ x: b.x + s[0] * b.width, y: b.y + s[1] * b.height })

/** The areas the seeds are in. */
function picked(rs: G.Region[], b: G.Rect, seeds: Seed[]): G.Region[] {
  const out = new Set<G.Region>()
  for (const s of seeds) {
    const r = G.regionAt(rs, unshare(b, s))
    if (r) out.add(r)
  }
  return [...out]
}

// -- the filled area ------------------------------------------------------------------------------------------------

interface Area {
  key: string
  /** The filled areas together (path units; '' when none). */
  d: string
  path: Path2D
  data: number[]
}
const areaCache = new WeakMap<object, Area>()

/** What a path with filled areas fills (null: its whole outline). */
export function filledArea(p: Path, d = pathString(p)): Area | null {
  const seeds = areasOf(p)
  if (!seeds) return null
  const key = `${p.windingRule ?? ''}${JSON.stringify(seeds)}${d}`
  const hit = areaCache.get(p)
  if (hit?.key === key) return hit
  const parts = picked(regionsOf(p, d), boxOf(d), seeds).map((r) => r.d)
  let ad = ''
  try {
    ad = parts.length > 1 ? G.unite(parts) : (parts[0] ?? '')
  } catch {
    ad = parts.join(' ')
  }
  const out = { key, d: ad, path: new Path2D(ad), data: ad ? (PathConvert.parse(ad) as number[]) : [] }
  areaCache.set(p, out)
  return out
}

let probe: CanvasRenderingContext2D | null = null
const inside = (path: Path2D, q: G.Pt) => {
  probe ??= document.createElement('canvas').getContext('2d')
  return !!probe?.isPointInPath(path, q.x, q.y)
}

/** The area under a point (path units), and whether it is filled. */
export function areaAt(p: Path, q: G.Pt): { d: string; filled: boolean } | null {
  const r = G.regionAt(regionsOf(p), q)
  if (!r) return null
  const a = filledArea(p)
  return { d: r.d, filled: a ? inside(a.path, r.inside) : hasFill(p) && r.covered.includes(0) }
}

/** The paint bucket: turn the fill of the area under a point (path units) on or off. A path with no fill gets the
 *  default one, filling only that area. True when it changed. */
export function toggleArea(p: Path, q: G.Pt): boolean {
  const d = pathString(p)
  const rs = regionsOf(p, d)
  const r = G.regionAt(rs, q)
  if (!r) return false
  const b = boxOf(d)
  const filled = hasFill(p)
  const seeds = areasOf(p)
  const whole = filled ? rs.filter((x) => x.covered.includes(0)) : []
  const now = seeds ? picked(rs, b, seeds) : whole
  const next = now.includes(r) ? now.filter((x) => x !== r) : [...now, r]
  const { areas: _a, ...data } = (p.data ?? {}) as Record<string, unknown>
  // Back to a plain path when that is what its whole outline fills.
  const plain = filled && next.length === whole.length && next.every((x) => whole.includes(x))
  p.data = (plain ? data : { ...data, areas: next.map((x) => share(b, x.inside)) }) as never
  if (!filled) p.fill = SHAPE_FILL
  p.forceRender()
  return true
}

/** After the outline changed from `before` (the point editor): the areas filled before stay filled, wherever they went. */
export function followAreas(p: Path, before: string) {
  if (!areasOf(p)) return
  const d = pathString(p)
  if (d === before) return
  const old = filledArea(p, before)
  if (!old) return
  const b = boxOf(d)
  const next = old.d ? regionsOf(p, d).filter((r) => inside(old.path, r.inside)) : []
  p.data = { ...p.data, areas: next.map((r) => share(b, r.inside)) } as never
}

/** After an undo puts areas back (a data change Leafer doesn't watch), the drawing catches up. */
const seen = new WeakMap<object, string>()
export function refreshAreas(root: IUI) {
  const walk = (u: IUI) => {
    if (u.tag === 'Path' && u.data?.vector) {
      const k = JSON.stringify(u.data.areas ?? null)
      const before = seen.get(u)
      seen.set(u, k)
      if (before !== undefined && before !== k) u.forceRender()
    }
    for (const c of u.children ?? []) walk(c)
  }
  walk(root)
}

// -- Leafer: the fill drawn and hit from the filled areas -----------------------------------------------------------

{
  const P = Paint as unknown as Record<string, (this: unknown, ...a: unknown[]) => void>
  type Canvas = { beginPath(): void }
  const areaFor = (ui: IUI) => (ui.tag === 'Path' && ui.data?.vector && areasOf(ui) ? filledArea(ui as Path) : null)
  for (const k of ['fill', 'fills']) {
    const base = P[k]
    P[k] = function (paint: unknown, ui: unknown, canvas: unknown, options: unknown) {
      const a = areaFor(ui as IUI)
      if (!a) return base.call(this, paint, ui, canvas, options)
      const c = canvas as Canvas
      c.beginPath()
      PathDrawer.drawPathByData(c as never, a.data as never)
      base.call(this, paint, ui, canvas, options)
      // The outline again, for the stroke drawn next.
      ;(ui as unknown as { __drawRenderPath(c: unknown): void }).__drawRenderPath(canvas)
    }
  }

  const leaf = LeaferPath.prototype as unknown as { __hitFill(inner: G.Pt): boolean }
  const hitFill = leaf.__hitFill
  leaf.__hitFill = function (this: Path, inner) {
    const a = areaFor(this)
    return a ? !!a.d && inside(a.path, inner) : hitFill.call(this, inner)
  }
}
