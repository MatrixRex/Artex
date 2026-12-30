/** Outline stroke in a vector card (docs/leafer-migration.md, phase 2 step 8): a path's stroke becomes a filled path of
 *  its own, its outline worked out by geometry.outlineStroke (width, joins, caps, miter limit, dash, alignment; the
 *  arrowheads Leafer draws are added) and filled with the stroke's paint (paint.strokeAsFill keeps a gradient where it
 *  was). A path with a fill keeps it (and its effects) as the path under the new outline; one without becomes the
 *  outline. A boolean group's stroke is its result's; a group's items are outlined one by one. A variable width
 *  stroke (widths.ts) or a brushed one (brushes.ts) becomes the outline it is drawn as. One undo step. */
import { Path, PathConvert, type Group, type IUI } from 'leafer-editor'
import type { History } from '../history'
import { isBoolGroup, resultOf } from './booleans'
import * as G from './geometry'
import { kindOf, strokeAsFill } from './paint'
import { isPlainGroup } from './structure'
import { drawnAsOutline, widthOutline } from './widths'

/** The stroke settings a path is outlined without (they belong to the stroke). */
const STROKE_ATTRS = ['stroke', 'strokeWidth', 'strokeAlign', 'strokeCap', 'strokeJoin', 'dashPattern', 'dashOffset', 'startArrow', 'endArrow', 'miterLimit'] as const
const EFFECT_ATTRS = ['shadow', 'innerShadow', 'filter'] as const

/** A path's data without its width points and brush (they belong to the stroke). */
const withoutWidths = (p: Path) => {
  const { widths: _w, brush: _b, ...data } = (p.data ?? {}) as Record<string, unknown>
  return data
}

const hasStroke = (p: Path) => kindOf(p.stroke) !== 'none' && ((p.strokeWidth as number) ?? 1) > 0

/** Whether an item has a stroke to outline (in it, for groups). */
export function canOutline(u: IUI): boolean {
  if (isBoolGroup(u)) {
    const r = resultOf(u)
    return !!r && hasStroke(r)
  }
  if (isPlainGroup(u)) return u.children.some(canOutline)
  return u.tag === 'Path' && !!u.data?.vector && hasStroke(u as Path)
}

/** A path's stroke outline in its own coordinates, as Leafer draws it (its arrowheads included; a variable width
 *  stroke: the outline it is drawn as, widths.ts). */
export function strokeOutline(p: Path): string {
  p.updateLayout()
  if (drawnAsOutline(p)) return widthOutline(p)?.d ?? ''
  const arrows = (p.startArrow && p.startArrow !== 'none') || (p.endArrow && p.endArrow !== 'none')
  // With arrowheads Leafer pulls the ends back for them.
  const d = p.getPathString(true, !!arrows)
  const width = (p.strokeWidth as number) ?? 1
  const style = {
    width,
    join: (p.strokeJoin ?? 'miter') as G.StrokeJoin,
    cap: (p.strokeCap ?? 'none') as G.StrokeCap,
    miterLimit: (p.miterLimit as number | undefined) ?? 10,
  }
  const parts = [G.outlineStroke(d, { ...style, dash: p.dashPattern as number[] | undefined, dashOffset: p.dashOffset as number | undefined, align: p.strokeAlign ?? 'center', evenOdd: p.windingRule === 'evenodd' })]
  // Heads: stroked like the line (no dash), filled ones filled too.
  const priv = (p as unknown as { __: Record<string, { data: number[]; fill?: boolean } | undefined> }).__
  for (const head of [priv.__startArrowPath, priv.__endArrowPath]) {
    if (!head?.data) continue
    const hd = PathConvert.stringify(PathConvert.toCanvasData(head.data, true))
    if (!hd) continue
    parts.push(G.outlineStroke(hd, style))
    if (head.fill) parts.push(hd)
  }
  const list = parts.filter((s) => s.trim())
  return list.length > 1 ? G.unite(list) : (list[0] ?? '')
}

/** One path's stroke as a new path in its place (or over it when it has a fill). Returns what replaces it. */
function outlinePath(p: Path, record: IUI[], jobs: (() => void)[]): IUI[] {
  const parent = p.parent as Group | null
  if (!parent || !hasStroke(p)) return [p]
  const d = strokeOutline(p)
  if (!d) return [p]
  const box = p.__layout.boxBounds
  const b = G.bounds(G.parse(d)) ?? { x: 0, y: 0, width: 0, height: 0 }
  const out = p.clone() as Path
  const keepFill = kindOf(p.fill) !== 'none'
  const unset: Record<string, undefined> = {}
  for (const k of STROKE_ATTRS) unset[k] = undefined
  out.set({ ...unset, ...(keepFill ? Object.fromEntries(EFFECT_ATTRS.map((k) => [k, undefined])) : {}), path: d, fill: strokeAsFill(p.stroke, box, b), windingRule: undefined, name: undefined, data: { vector: 1 } } as never)
  record.push(p, out)
  jobs.push(() => {
    parent.addAt(out, parent.children.indexOf(p) + 1)
    if (keepFill) p.set({ ...unset, data: withoutWidths(p) } as never)
    else p.remove()
  })
  return keepFill ? [p, out] : [out]
}

/** A boolean group's stroke (its result's) as a path over it in its parent; a group without a fill goes. */
function outlineBool(g: Group, record: IUI[], jobs: (() => void)[]): IUI[] {
  const parent = g.parent as Group | null
  const r = resultOf(g)
  if (!parent || !r || !hasStroke(r)) return [g]
  const d = strokeOutline(r)
  if (!d) return [g]
  const m = G.multiply(g.localTransform, r.localTransform)
  const placed = G.transformPath(d, m)
  const box = r.__layout.boxBounds
  const own = G.bounds(G.parse(d)) ?? box
  const out = new Path({
    path: placed, fill: strokeAsFill(r.stroke, box, own), opacity: g.opacity, editable: true, editInner: 'ArtexNone', data: { vector: 1 },
  } as never)
  // (The gradient was placed in the result's own box; a turned or scaled group moves it with the path's box.)
  const keepFill = kindOf(r.fill) !== 'none'
  const unset: Record<string, undefined> = {}
  for (const k of STROKE_ATTRS) unset[k] = undefined
  if (!keepFill) for (const k of EFFECT_ATTRS) (out as unknown as Record<string, unknown>)[k] = r[k]
  record.push(g, r, out)
  jobs.push(() => {
    parent.addAt(out, parent.children.indexOf(g) + 1)
    if (keepFill) r.set({ ...unset, data: withoutWidths(r) } as never)
    else g.remove()
  })
  return keepFill ? [g, out] : [out]
}

/** Outline the strokes of these items (paths, boolean groups, and the items in groups). One undo step.
 *  Returns what to select afterwards. */
export function outlineItems(items: IUI[], history: History): IUI[] {
  const record: IUI[] = []
  const jobs: (() => void)[] = []
  const walk = (u: IUI): IUI[] => {
    if (isBoolGroup(u)) return outlineBool(u, record, jobs)
    if (isPlainGroup(u)) {
      u.children.forEach(walk)
      return [u]
    }
    if (u.tag === 'Path' && u.data?.vector) return outlinePath(u as Path, record, jobs)
    return [u]
  }
  const out = items.flatMap(walk)
  if (!jobs.length) return items
  history.record(record, () => jobs.forEach((j) => j()))
  return out
}
