/** Region tools in an open vector card (docs/leafer-migration.md, phase 2 step 5). They work on the closed areas
 *  where the card's outlines cross (geometry.regions) and write ordinary paths back, styled like the paths they came
 *  from. Each gesture is one undo step.
 *  - Shape builder (Shift+S): drag across areas to merge them into one path (the shapes they came from lose that
 *    part); Alt+click or Alt+drag rubs areas out of the shapes. Works on the paths selected when it was picked, or
 *    all of them.
 *  - Cut (X): drag a line across paths to cut them there: a filled path falls into pieces, an outline is split.
 *  - Path eraser (Shift+E): rub out parts of paths along a stroke (its width in the toolbar).
 *  Boolean groups bound areas but are not changed; live shapes and rounded paths become plain paths when cut. */
import { create } from 'zustand'
import { Path, type App, type Group, type IUI, type PointerEvent } from 'leafer-editor'
import type { History } from '../history'
import { useTools } from '../tools'
import { isBoolGroup, resultOf, styleOf } from './booleans'
import { isVectorPath } from './doc'
import * as G from './geometry'
import { pathString } from './shapes'
import type { RegionTool } from './state'

/** What the overlay draws (doc coordinates): the area under the pointer, the areas a drag has picked, the cut line
 *  and the eraser's stroke. `eraser` is the eraser's width in screen pixels. */
export const useRegions = create<{
  hover: string | null
  marked: string[]
  remove: boolean
  line: [G.Pt, G.Pt] | null
  trail: G.Pt[] | null
  eraser: number
}>(() => ({ hover: null, marked: [], remove: false, line: null, trail: null, eraser: 16 }))

interface Source {
  ui: Path | Group
  /** Outline in doc coordinates. */
  d: string
  filled: boolean
  evenOdd: boolean
  /** A plain path the tools may change (not a boolean group). */
  editable: boolean
}

const painted = (v: unknown) => !!v && v !== 'none' && v !== 'transparent'
const colourOf = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : v && typeof v === 'object' ? ((v as { color?: string }).color ?? undefined) : undefined

/** Every contour closed (so cutting areas out of it keeps it what it was). */
const allClosed = (d: string) => G.parse(d).every((c) => c.closed)

type Gesture =
  | { tool: 'builder'; remove: boolean; marked: Set<G.Region>; last: G.Pt }
  | { tool: 'cut'; a: G.Pt; b: G.Pt }
  | { tool: 'pathEraser'; pts: G.Pt[]; width: number }

export interface RegionHost {
  app: App
  history: History
  doc: () => Group | null
  changed: () => void
}

export class RegionTools {
  /** Shape builder: the paths it works on (empty: all of them). */
  scope: IUI[] = []
  private g: Gesture | null = null
  private cache: { key: string; srcs: Source[]; regions: G.Region[] } | null = null

  constructor(private host: RegionHost) {}

  get busy() {
    return !!this.g
  }

  /** The tool was picked (the selection is still there) or put down. */
  pick(tool: RegionTool | null) {
    const doc = this.host.doc()
    this.scope = tool === 'builder' && doc ? this.host.app.editor.list.filter((u) => u.parent === doc && (isVectorPath(u) || isBoolGroup(u))) : []
    this.g = null
    this.cache = null
    useRegions.setState({ hover: null, marked: [], line: null, trail: null })
  }

  private point(e: PointerEvent): G.Pt {
    const p = this.host.doc()!.getInnerPoint({ x: e.x, y: e.y })
    return { x: p.x, y: p.y }
  }

  /** Doc units per screen pixel. */
  private px() {
    const m = this.host.doc()!.worldTransform
    return 1 / (Math.hypot(m.a, m.b) || 1)
  }

  private sources(onlyScope: boolean): Source[] {
    const doc = this.host.doc()
    if (!doc) return []
    const scope = onlyScope && this.scope.length ? new Set(this.scope.filter((u) => u.parent === doc)) : null
    const out: Source[] = []
    for (const c of doc.children) {
      if (scope && !scope.has(c)) continue
      if (c.visible === false) continue
      if (isVectorPath(c)) {
        out.push({ ui: c, d: G.transformPath(pathString(c), c.localTransform), filled: painted(c.fill), evenOdd: c.windingRule === 'evenodd', editable: true })
      } else if (isBoolGroup(c)) {
        const r = resultOf(c)
        if (!r) continue
        const d = G.transformPath(G.transformPath(pathString(r), r.localTransform), c.localTransform)
        out.push({ ui: c, d, filled: painted(r.fill), evenOdd: r.windingRule === 'evenodd', editable: false })
      }
    }
    return out.filter((s) => s.d.trim())
  }

  /** The areas of the current sources (worked out again only when they change). */
  private areas(onlyScope: boolean) {
    const srcs = this.sources(onlyScope)
    const key = (onlyScope ? 'scope|' : '') + srcs.map((s) => `${s.d}#${s.filled}${s.evenOdd}`).join('|')
    if (this.cache?.key !== key) {
      let regions: G.Region[] = []
      try {
        regions = G.regions(srcs.map((s) => ({ d: s.d, filled: s.filled, evenOdd: s.evenOdd })))
      } catch {
        /* none */
      }
      this.cache = { key, srcs, regions }
    }
    return this.cache
  }

  // -- pointer ------------------------------------------------------------------------------------------------------

  down(e: PointerEvent, tool: RegionTool) {
    const p = this.point(e)
    if (tool === 'builder') {
      const g: Gesture = { tool, remove: !!e.altKey, marked: new Set(), last: p }
      this.g = g
      this.mark(g, p)
    } else if (tool === 'cut') this.g = { tool, a: p, b: p }
    else this.g = { tool, pts: [p], width: useRegions.getState().eraser * this.px() }
    this.show(e)
  }

  move(e: PointerEvent, tool: RegionTool) {
    const p = this.point(e)
    const g = this.g
    if (g?.tool === 'builder') {
      // Every area the pointer passed over, not just where the events landed.
      const step = 2 * this.px()
      const n = Math.max(1, Math.ceil(Math.hypot(p.x - g.last.x, p.y - g.last.y) / step))
      for (let i = 1; i <= n; i++) this.mark(g, { x: g.last.x + ((p.x - g.last.x) * i) / n, y: g.last.y + ((p.y - g.last.y) * i) / n })
      g.last = p
    } else if (g?.tool === 'cut') {
      g.b = e.shiftKey ? snap45(g.a, p) : p
    } else if (g?.tool === 'pathEraser') {
      const last = g.pts[g.pts.length - 1]
      if (Math.hypot(p.x - last.x, p.y - last.y) >= this.px()) g.pts.push(p)
    }
    this.show(e, tool, p)
  }

  up() {
    const g = this.g
    this.g = null
    if (!g) return
    if (g.tool === 'builder') this.build(g)
    else if (g.tool === 'cut') this.cut(g.a, g.b)
    else this.erase(g.pts, g.width)
    useRegions.setState({ marked: [], line: null, trail: null })
  }

  private mark(g: Extract<Gesture, { tool: 'builder' }>, p: G.Pt) {
    const r = G.regionAt(this.areas(true).regions, p)
    if (r) g.marked.add(r)
  }

  /** The overlay catches up with the gesture, or shows the area under the pointer. */
  private show(e: PointerEvent, tool = useTools.getState().tool as RegionTool, p = this.point(e)) {
    const g = this.g
    const hover = tool === 'builder' && !g ? (G.regionAt(this.areas(true).regions, p)?.d ?? null) : null
    useRegions.setState({
      hover,
      remove: g?.tool === 'builder' ? g.remove : !!e.altKey,
      marked: g?.tool === 'builder' ? [...g.marked].map((r) => r.d) : [],
      line: g?.tool === 'cut' ? [g.a, g.b] : null,
      trail: g?.tool === 'pathEraser' ? [...g.pts] : null,
    })
  }

  leaveHover() {
    if (!this.g) useRegions.setState({ hover: null })
  }

  // -- writing paths back ---------------------------------------------------------------------------------------------

  /** A path takes new outlines (doc coordinates): the first in its place, the others as copies just above it. A live
   *  shape or rounded path becomes a plain path. No outlines: it goes. Returns the copies. */
  private replace(p: Path, ds: string[]): Path[] {
    const doc = this.host.doc()!
    const local = (d: string) => G.transformPath(d, G.invert(p.localTransform))
    const list = ds.filter((d) => d.trim())
    if (!list.length) {
      p.remove()
      return []
    }
    const { shape: _s, src: _src, radii: _r, smooth: _m, ...data } = (p.data ?? {}) as Record<string, unknown>
    p.data = data
    const copies = list.slice(1).map((d) => p.clone({ path: local(d) }) as Path)
    p.path = local(list[0])
    // An open path cut in pieces: its start cap stays on the first, its end cap goes to the last.
    if (copies.length) {
      const end = p.endArrow
      p.endArrow = 'none' as never
      copies.forEach((c, i) => {
        c.startArrow = 'none' as never
        if (i < copies.length - 1) c.endArrow = 'none' as never
        else c.endArrow = end as never
      })
    }
    let at = doc.children.indexOf(p) + 1
    for (const c of copies) doc.addAt(c, at++)
    return copies
  }

  /** One undo step: `run` changes `els` and returns the paths it added. */
  private step(els: IUI[], run: () => IUI[]) {
    const before = this.host.history.snapshot(els)
    const added = run()
    // The paths it added weren't there before.
    this.host.history.commit([...before, ...this.host.history.snapshot(added).map((s) => ({ ...s, parent: null, index: -1 }))])
    this.host.changed()
  }

  // -- shape builder --------------------------------------------------------------------------------------------------

  private build(g: Extract<Gesture, { tool: 'builder' }>) {
    const { srcs } = this.areas(true)
    const marked = [...g.marked]
    if (!marked.length) return
    const area = G.unite(marked.map((r) => r.d))
    const doc = this.host.doc()!
    // Shapes lose the picked area (outlines that are open stay as they are).
    const cuts: { s: Source; d: string }[] = []
    for (const s of srcs) {
      if (!s.editable || (!s.filled && !allClosed(s.d))) continue
      const before = G.areaOf(s.d, s.evenOdd)
      const d = G.boolean(s.d, area, 'subtract', s.evenOdd)
      if (Math.abs(G.areaOf(d) - before) > 1e-6 * Math.max(1, before)) cuts.push({ s, d })
    }
    const touched = cuts.map((c) => c.s.ui)
    if (g.remove) {
      if (!cuts.length) return
      this.step(touched, () => {
        for (const c of cuts) this.replace(c.s.ui as Path, [c.d])
        this.scope = this.scope.filter((u) => u.parent)
        return []
      })
      return
    }
    // The merged path looks like the top shape that covered it (or bounds it).
    const covering = marked.flatMap((r) => r.covered)
    const bounding = marked.flatMap((r) => r.edges)
    const top = srcs[Math.max(...(covering.length ? covering : bounding))]
    const style = styleOf(top.ui)
    if (!top.filled) style.fill = colourOf(style.stroke) ?? '#ffffff'
    const merged = new Path({ ...style, windingRule: undefined, path: area, editable: true, editInner: 'ArtexNone', data: { vector: 1 } } as never)
    const topIndex = Math.max(...[...covering, ...bounding].map((i) => doc.children.indexOf(srcs[i].ui)))
    this.step(touched, () => {
      // Above the top shape involved (before any of them goes).
      doc.addAt(merged, topIndex + 1)
      for (const c of cuts) this.replace(c.s.ui as Path, [c.d])
      this.scope = [...this.scope.filter((u) => u.parent), ...(this.scope.length ? [merged] : [])]
      return [merged]
    })
  }

  // -- cut ------------------------------------------------------------------------------------------------------------

  private cut(a: G.Pt, b: G.Pt) {
    if (Math.hypot(b.x - a.x, b.y - a.y) < 2 * this.px()) return
    const jobs: { p: Path; ds: string[] }[] = []
    for (const s of this.sources(false)) {
      if (!s.editable) continue
      if (s.filled) {
        const pieces = G.knife(s.d, s.evenOdd, a, b)
        if (pieces) jobs.push({ p: s.ui as Path, ds: pieces })
      } else {
        const r = G.splitAt(s.d, a, b)
        if (r) jobs.push({ p: s.ui as Path, ds: [...(r.rest.trim() ? [r.rest] : []), ...r.pieces] })
      }
    }
    if (!jobs.length) return
    this.step(
      jobs.map((j) => j.p),
      () => jobs.flatMap((j) => this.replace(j.p, j.ds)),
    )
  }

  // -- eraser ---------------------------------------------------------------------------------------------------------

  private erase(pts: G.Pt[], width: number) {
    const jobs: { p: Path; d: string }[] = []
    for (const s of this.sources(false)) {
      if (!s.editable) continue
      const d = G.erase(s.d, s.evenOdd, s.filled, pts, width)
      if (d !== null) jobs.push({ p: s.ui as Path, d })
    }
    if (!jobs.length) return
    this.step(
      jobs.map((j) => j.p),
      () => jobs.flatMap((j) => this.replace(j.p, [j.d])),
    )
  }
}

/** The pointer's end of a line kept to 45° steps. */
function snap45(a: G.Pt, p: G.Pt): G.Pt {
  const ang = Math.round(Math.atan2(p.y - a.y, p.x - a.x) / (Math.PI / 4)) * (Math.PI / 4)
  const l = Math.hypot(p.x - a.x, p.y - a.y)
  return { x: a.x + Math.cos(ang) * l, y: a.y + Math.sin(ang) * l }
}
