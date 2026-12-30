/** Point editing of one vector path, Figma style (its "vector edit mode"), and the pen.
 *
 *  Move mode: click a point or a segment to select it (Shift adds), drag them to move them, drag a handle to shape a
 *  curve (handles keep the point's mirror mode; Alt breaks it). Drag on empty space for a marquee, or in lasso mode (Q)
 *  draw round the points. Two or more selected points get a box: drag a corner to scale them (Shift keeps the
 *  proportions, Alt scales from the centre), or just outside a corner to rotate them (Shift: 15° steps).
 *  Ctrl+drag a point pulls out mirrored handles (bend); Ctrl+click a point steps it through straight, mirrored, aligned
 *  and broken handles; Ctrl+drag a curve bends it. Double-click the outline to add a point, off it to leave.
 *  Delete removes the selected points and segments and breaks the path there; Shift+Delete removes points and heals
 *  the path round them (Figma's delete and heal).
 *  Paint bucket (K): click a closed area of the path to turn its fill on or off (areas.ts); the outline stays.
 *  Pen mode: click for corners, drag for curves (Alt: only the outgoing handle), click the first point to close,
 *  click an open end to continue it, click the outline to add a point; Backspace takes the last point back, Enter or
 *  Esc ends the path.
 *  Keys: arrows nudge (Shift: 10), Delete removes points, Tab / Shift+Tab step through points, Ctrl+A selects all,
 *  Ctrl+J joins two open ends (or closes a path), Esc / Enter leaves.
 *  Every gesture is one undo step on the board's history. */
import { create } from 'zustand'
import type { App, ICursorType, IPointData, Path, PointerEvent } from 'leafer-editor'
import type { History } from '../history'
import * as G from './geometry'
import type { Contour, Mirror, VNode } from './geometry'
import { pathString, setSource, sourceOf } from './shapes'
import { areaAt, followAreas, toggleArea } from './areas'

export type EditMode = 'move' | 'pen' | 'bucket'
export const key = (c: number, i: number) => `${c}:${i}`
const unkey = (k: string) => k.split(':').map(Number) as [number, number]

/** What the overlay and toolbar read (rev changes whenever they should redraw). */
export const useEdit = create<{ open: boolean; rev: number; mode: EditMode; lasso: boolean; drawing: boolean; selected: number; segments: number; mirror: Mirror | 'mixed' | null; radius: number | null }>(() => ({
  open: false, rev: 0, mode: 'move', lasso: false, drawing: false, selected: 0, segments: 0, mirror: null, radius: null,
}))

const NODE_R = 7
const HANDLE_R = 6
const LINE_R = 5

type Drag =
  | { kind: 'nodes'; start: IPointData; base: Contour[]; moved: boolean; keepOnly?: string; keepSeg?: string }
  | { kind: 'handle'; c: number; i: number; which: 'in' | 'out' }
  | { kind: 'marquee'; a: IPointData; b: IPointData; add: boolean }
  | { kind: 'lasso'; pts: IPointData[]; add: boolean }
  | { kind: 'scale'; corner: IPointData; anchor: IPointData; center: IPointData; base: Contour[] }
  | { kind: 'rotate'; start: IPointData; center: IPointData; base: Contour[] }
  | { kind: 'bend-node'; c: number; i: number; start: IPointData; moved: boolean }
  | { kind: 'bend-curve'; c: number; curve: number; t: number; base: Contour[] }
  | { kind: 'pen-handle'; c: number; i: number; closing: boolean }

export class PathEditor {
  target: Path | null = null
  cs: Contour[] = []
  sel = new Set<string>()
  /** Selected segments, keyed by the point they start at (segment i runs from point i to the next). */
  segs = new Set<string>()
  mode: EditMode = 'move'
  lasso = false
  /** Pen: the contour being drawn (its last point is the end). */
  drawing: { c: number } | null = null
  /** Pointer position (world), for the pen's preview line. */
  hover: IPointData | null = null
  /** Paint bucket: the pointer (path units), for the area under it. */
  hoverAt: IPointData | null = null
  drag: Drag | null = null
  private snap: ReturnType<History['snapshot']> | null = null
  private written = ''
  /** Called when point editing ends. */
  private onClose: (() => void) | null = null
  /** Called when the pen finishes a path (Enter, Esc, or closing it). */
  onPenDone: (() => void) | null = null
  /** Called after every change to the path (a boolean group it is in works its result out again). */
  onWrite: (() => void) | null = null
  /** Snaps a point (the path's own units) given the path's other points (snapping.ts; set by session.ts). */
  snapper: ((p: IPointData, own: IPointData[]) => IPointData) | null = null

  /** The points a move takes: the selected ones and the ends of the selected segments. */
  moving() {
    const out = new Set(this.sel)
    for (const k of this.segs) {
      const [c, i] = unkey(k)
      const n = this.cs[c]?.nodes.length ?? 0
      if (!n) continue
      out.add(k)
      out.add(key(c, (i + 1) % n))
    }
    return out
  }

  private clearSel() {
    this.sel.clear()
    this.segs.clear()
  }

  /** The path's points that aren't moving (what a dragged point can snap to besides other paths). */
  private unselected(cs: Contour[]): IPointData[] {
    const m = this.moving()
    return cs.flatMap((c, ci) => c.nodes.filter((_, i) => !m.has(key(ci, i))))
  }

  constructor(
    private app: App,
    private history: History,
  ) {}

  open(path: Path, opts: { mode?: EditMode; onClose?: () => void } = {}) {
    if (this.target && this.target !== path) this.close()
    this.target = path
    this.onClose = opts.onClose ?? null
    this.mode = opts.mode ?? 'move'
    this.lasso = false
    this.drawing = null
    this.clearSel()
    this.read()
    this.app.editor.cancel()
    this.emit()
  }

  close() {
    if (!this.target) return
    this.finishDrawing()
    this.end()
    this.target = null
    this.cs = []
    this.clearSel()
    this.drag = null
    this.hover = null
    const cb = this.onClose
    this.onClose = null
    useEdit.setState({ open: false, drawing: false, selected: 0, segments: 0, lasso: false })
    cb?.()
  }

  setMode(mode: EditMode) {
    if (mode !== 'pen') this.finishDrawing()
    this.mode = mode
    if (mode !== 'move') this.lasso = false
    this.hoverAt = null
    this.emit()
  }

  toggleLasso() {
    this.lasso = !this.lasso
    if (this.lasso) this.mode = 'move'
    this.emit()
  }

  // -- model ----------------------------------------------------------------------------------------------------------

  private pathString() {
    return this.target ? pathString(this.target) : ''
  }

  /** The points are the path's source: a shape's outline or a rounded path's sharp corners (shapes.ts). */
  private read() {
    this.written = this.pathString()
    this.cs = this.target ? sourceOf(this.target) : []
  }

  /** The path changed under us (undo, redo): read it again. */
  resync() {
    if (!this.target) return false
    if (this.pathString() === this.written) return false
    this.read()
    this.clearSel()
    this.drawing = null
    this.emit()
    return true
  }

  private write() {
    const before = this.written
    setSource(this.target!, this.cs)
    this.written = this.pathString()
    followAreas(this.target!, before)
    this.onWrite?.()
    this.emit()
  }

  emit() {
    const nodes = [...this.sel].map((k) => this.nodeAt(k)).filter((n): n is VNode => !!n)
    const ms = new Set(nodes.map((n) => n.mirror))
    const rs = new Set(nodes.map((n) => n.r ?? 0))
    useEdit.setState((s) => ({
      open: !!this.target, rev: s.rev + 1, mode: this.mode, lasso: this.lasso, drawing: !!this.drawing, selected: nodes.length, segments: this.segs.size,
      mirror: nodes.length ? (ms.size === 1 ? [...ms][0] : 'mixed') : null,
      radius: nodes.length && rs.size === 1 ? [...rs][0] : null,
    }))
  }

  nodeAt(k: string) {
    const [c, i] = unkey(k)
    return this.cs[c]?.nodes[i] ?? null
  }

  private begin() {
    if (this.target) this.snap = this.history.snapshot([this.target])
  }

  private end() {
    if (this.snap) this.history.commit(this.snap)
    this.snap = null
  }

  /** One undo step around a change. */
  private step(fn: () => void) {
    this.begin()
    fn()
    this.write()
    this.end()
  }

  // -- coordinates ------------------------------------------------------------------------------------------------------

  inner(w: IPointData): IPointData {
    return this.target!.getInnerPoint(w)
  }

  world(p: IPointData): IPointData {
    return this.target!.getWorldPoint(p)
  }

  /** Inner units per screen pixel. */
  private get px() {
    const m = this.target!.worldTransform
    return 1 / (Math.hypot(m.a, m.b) || 1)
  }

  /** Which handles show: those of selected points and their neighbours, and of the point the pen is drawing from. */
  handlesShown(c: number, i: number) {
    const n = this.cs[c].nodes.length
    const m = this.moving()
    const near = (j: number) => m.has(key(c, j))
    const closed = this.cs[c].closed
    if (near(i)) return true
    if (i > 0 || closed) if (near((i - 1 + n) % n)) return true
    if (i < n - 1 || closed) if (near((i + 1) % n)) return true
    return !!this.drawing && this.drawing.c === c && i === n - 1
  }

  /** The box (inner coordinates) round two or more selected points and segments. */
  selectionBox(): G.Rect | null {
    // Not for a single segment: dragging it moves it.
    if (this.sel.size + this.segs.size < 2) return null
    const m = this.moving()
    const pts = [...m].map((k) => this.nodeAt(k)).filter((n): n is VNode => !!n)
    const xs = pts.map((p) => p.x)
    const ys = pts.map((p) => p.y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    const r = { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
    return r.width < 1e-6 && r.height < 1e-6 ? null : r
  }

  // -- hit testing (world) ---------------------------------------------------------------------------------------------

  private hitNode(w: IPointData): [number, number] | null {
    let best: [number, number] | null = null
    let bd = NODE_R
    this.cs.forEach((c, ci) =>
      c.nodes.forEach((n, i) => {
        const p = this.world(n)
        const d = Math.hypot(p.x - w.x, p.y - w.y)
        if (d <= bd) {
          bd = d
          best = [ci, i]
        }
      }),
    )
    return best
  }

  private hitHandle(w: IPointData): { c: number; i: number; which: 'in' | 'out' } | null {
    for (let ci = 0; ci < this.cs.length; ci++)
      for (let i = 0; i < this.cs[ci].nodes.length; i++) {
        if (!this.handlesShown(ci, i)) continue
        const n = this.cs[ci].nodes[i]
        for (const which of ['out', 'in'] as const) {
          const hx = which === 'in' ? n.ix : n.ox
          const hy = which === 'in' ? n.iy : n.oy
          if (!hx && !hy) continue
          const p = this.world({ x: n.x + hx, y: n.y + hy })
          if (Math.hypot(p.x - w.x, p.y - w.y) <= HANDLE_R) return { c: ci, i, which }
        }
      }
    return null
  }

  private hitLine(w: IPointData) {
    const h = G.nearest(this.cs, this.inner(w))
    return h && h.dist <= LINE_R * this.px ? h : null
  }

  private hitBox(w: IPointData): Drag | null {
    const b = this.selectionBox()
    if (!b) return null
    const corners = [
      { x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height },
    ]
    const center = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    for (let k = 0; k < 4; k++) {
      const s = this.world(corners[k])
      const d = Math.hypot(s.x - w.x, s.y - w.y)
      if (d <= 6) return { kind: 'scale', corner: corners[k], anchor: corners[(k + 2) % 4], center, base: G.clone(this.cs) }
      // Just outside a corner (away from the centre): rotate.
      const sc = this.world(center)
      if (d <= 20 && Math.hypot(w.x - sc.x, w.y - sc.y) > Math.hypot(s.x - sc.x, s.y - sc.y)) return { kind: 'rotate', start: this.inner(w), center, base: G.clone(this.cs) }
    }
    return null
  }

  /** Cursor for the point under the pointer (the board shows it). */
  cursorAt(w: IPointData): ICursorType {
    if (this.mode === 'pen' || this.mode === 'bucket') return 'crosshair'
    const box = this.hitBox(w)
    if (box?.kind === 'scale') return 'nwse-resize'
    if (box?.kind === 'rotate') return 'alias'
    if (this.hitHandle(w) || this.hitNode(w)) return 'pointer'
    if (this.hitLine(w)) return 'move'
    return 'default'
  }

  // -- pointer --------------------------------------------------------------------------------------------------------

  down(e: PointerEvent) {
    if (!this.target) return
    this.resync()
    const w = { x: e.x, y: e.y }
    if (this.mode === 'pen') return this.penDown(w, e)
    if (this.mode === 'bucket') return this.fillAt(w)
    const mod = e.ctrlKey || e.metaKey
    this.begin()
    if (this.lasso) {
      this.drag = { kind: 'lasso', pts: [w], add: e.shiftKey }
      return this.emit()
    }
    const handle = this.hitHandle(w)
    if (handle && !mod) {
      this.drag = { kind: 'handle', ...handle }
      return
    }
    const box = !mod && this.hitBox(w)
    if (box) {
      this.drag = box
      return
    }
    const hitN = this.hitNode(w)
    if (hitN) {
      const k = key(...hitN)
      if (mod) {
        this.sel = new Set([k])
        this.segs.clear()
        this.drag = { kind: 'bend-node', c: hitN[0], i: hitN[1], start: this.inner(w), moved: false }
        return this.emit()
      }
      let keepOnly: string | undefined
      if (e.shiftKey) {
        if (this.sel.has(k)) this.sel.delete(k)
        else this.sel.add(k)
      } else if (!this.sel.has(k)) {
        this.sel = new Set([k])
        this.segs.clear()
      } else keepOnly = k // a click (no drag) on a selected point selects only it
      this.drag = { kind: 'nodes', start: this.inner(w), base: G.clone(this.cs), moved: false, keepOnly }
      return this.emit()
    }
    const line = this.hitLine(w)
    if (line) {
      if (mod) {
        this.drag = { kind: 'bend-curve', c: line.contour, curve: line.curve, t: line.t, base: G.clone(this.cs) }
        return
      }
      // The segment itself is selected (a drag moves its ends; Delete takes only it).
      const k = key(line.contour, line.curve)
      let keepSeg: string | undefined
      if (e.shiftKey) {
        if (this.segs.has(k)) this.segs.delete(k)
        else this.segs.add(k)
      } else if (!this.segs.has(k)) {
        this.clearSel()
        this.segs.add(k)
      } else keepSeg = k
      this.drag = { kind: 'nodes', start: this.inner(w), base: G.clone(this.cs), moved: false, keepSeg }
      return this.emit()
    }
    if (!e.shiftKey) this.clearSel()
    this.drag = { kind: 'marquee', a: w, b: w, add: e.shiftKey }
    this.emit()
  }

  move(e: PointerEvent) {
    if (!this.target) return
    const w = { x: e.x, y: e.y }
    this.hover = w
    const d = this.drag
    if (!d) {
      if (this.mode === 'pen' && this.drawing) this.emit()
      if (this.mode === 'bucket') {
        this.hoverAt = this.inner(w)
        this.emit()
      }
      return
    }
    const p = this.inner(w)
    switch (d.kind) {
      case 'nodes': {
        let dx = p.x - d.start.x
        let dy = p.y - d.start.y
        if (!d.moved && Math.hypot(dx, dy) < 2 * this.px) return
        d.moved = true
        if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0)
        // The selected point nearest the press leads: it snaps, and the others move with it.
        const m = this.moving()
        if (this.snapper && !e.shiftKey) {
          let lead: IPointData | null = null
          for (const k of m) {
            const [ci, i] = unkey(k)
            const n = d.base[ci]?.nodes[i]
            if (n && (!lead || Math.hypot(n.x - d.start.x, n.y - d.start.y) < Math.hypot(lead.x - d.start.x, lead.y - d.start.y))) lead = n
          }
          if (lead) {
            const q = this.snapper({ x: lead.x + dx, y: lead.y + dy }, this.unselected(d.base))
            dx = q.x - lead.x
            dy = q.y - lead.y
          }
        }
        this.cs = G.clone(d.base)
        for (const k of m) {
          const n = this.nodeAt(k)
          if (n) (n.x += dx), (n.y += dy)
        }
        break
      }
      case 'handle': {
        const n = this.cs[d.c].nodes[d.i]
        setHandle(n, d.which, p.x - n.x, p.y - n.y, e.altKey)
        break
      }
      case 'marquee':
        d.b = w
        this.selectIn((q) => q.x >= Math.min(d.a.x, d.b.x) && q.x <= Math.max(d.a.x, d.b.x) && q.y >= Math.min(d.a.y, d.b.y) && q.y <= Math.max(d.a.y, d.b.y), d.add)
        return this.emit()
      case 'lasso': {
        const last = d.pts[d.pts.length - 1]
        if (Math.hypot(w.x - last.x, w.y - last.y) > 3) d.pts.push(w)
        this.selectIn((q) => inPolygon(q, d.pts), d.add)
        return this.emit()
      }
      case 'scale': {
        const a = e.altKey ? d.center : d.anchor
        const span = (k: 'x' | 'y') => d.corner[k] - a[k]
        let sx = Math.abs(span('x')) > 1e-9 ? (p.x - a.x) / span('x') : 1
        let sy = Math.abs(span('y')) > 1e-9 ? (p.y - a.y) / span('y') : 1
        if (e.shiftKey) {
          const s = Math.max(Math.abs(sx), Math.abs(sy))
          sx = Math.sign(sx || 1) * s
          sy = Math.sign(sy || 1) * s
        }
        this.cs = G.clone(d.base)
        for (const k of this.moving()) {
          const n = this.nodeAt(k)
          if (!n) continue
          n.x = a.x + (n.x - a.x) * sx
          n.y = a.y + (n.y - a.y) * sy
          n.ix *= sx
          n.iy *= sy
          n.ox *= sx
          n.oy *= sy
        }
        break
      }
      case 'rotate': {
        let ang = Math.atan2(p.y - d.center.y, p.x - d.center.x) - Math.atan2(d.start.y - d.center.y, d.start.x - d.center.x)
        if (e.shiftKey) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12)
        const cos = Math.cos(ang)
        const sin = Math.sin(ang)
        const rot = (x: number, y: number) => [x * cos - y * sin, x * sin + y * cos]
        this.cs = G.clone(d.base)
        for (const k of this.moving()) {
          const n = this.nodeAt(k)
          if (!n) continue
          const [x, y] = rot(n.x - d.center.x, n.y - d.center.y)
          n.x = d.center.x + x
          n.y = d.center.y + y
          ;[n.ix, n.iy] = rot(n.ix, n.iy)
          ;[n.ox, n.oy] = rot(n.ox, n.oy)
        }
        break
      }
      case 'bend-node': {
        const n = this.cs[d.c].nodes[d.i]
        const dx = p.x - n.x
        const dy = p.y - n.y
        if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 2 * this.px) return
        d.moved = true
        n.ox = dx
        n.oy = dy
        n.ix = -dx
        n.iy = -dy
        n.mirror = 'all'
        break
      }
      case 'bend-curve':
        this.cs = G.clone(d.base)
        G.bendCurve(this.cs[d.c], d.curve, d.t, p)
        break
      case 'pen-handle': {
        const n = this.cs[d.c].nodes[d.i]
        const dx = p.x - n.x
        const dy = p.y - n.y
        if (Math.hypot(dx, dy) < 2 * this.px) return
        if (d.closing) {
          // Closing on the first point: shape the closing curve, keeping the first point's handles in line.
          n.ix = -dx
          n.iy = -dy
          if (!e.altKey) (n.ox = dx), (n.oy = dy), (n.mirror = 'all')
        } else {
          n.ox = dx
          n.oy = dy
          if (!e.altKey) (n.ix = -dx), (n.iy = -dy), (n.mirror = 'all')
          else n.mirror = 'none'
        }
        break
      }
    }
    this.write()
  }

  up() {
    const d = this.drag
    this.drag = null
    if (!this.target || !d) return
    // A click (no drag) on a selected point or segment selects only it.
    if (d.kind === 'nodes' && !d.moved && d.keepOnly) {
      this.clearSel()
      this.sel.add(d.keepOnly)
    }
    if (d.kind === 'nodes' && !d.moved && d.keepSeg) {
      this.clearSel()
      this.segs.add(d.keepSeg)
    }
    if (d.kind === 'bend-node' && !d.moved) {
      // Ctrl+click: the point's next corner kind.
      cycleCorner(this.cs[d.c], d.i)
      this.write()
    }
    if (d.kind === 'pen-handle' && d.closing) {
      this.drawing = null
      this.end()
      this.emit()
      return this.onPenDone?.()
    }
    this.end()
    this.emit()
  }

  /** Double-click: a new point on the outline, or leave point editing when it lands on nothing. */
  doubleTap(e: PointerEvent) {
    if (!this.target || this.mode === 'pen') return
    const w = { x: e.x, y: e.y }
    // The bucket: on an area the two clicks did the work; off the path it leaves.
    if (this.mode === 'bucket') return void (areaAt(this.target, this.inner(w)) || this.hitLine(w) || this.close())
    if (this.hitNode(w) || this.hitHandle(w)) return
    const line = this.hitLine(w)
    if (!line) return this.close()
    this.step(() => {
      const i = G.insertNode(this.cs[line.contour], line.curve, line.t)
      this.segs.clear()
      this.sel = new Set([key(line.contour, i)])
    })
  }

  // -- paint bucket ---------------------------------------------------------------------------------------------------

  /** Turn the fill of the area under a world point on or off: one undo step. */
  private fillAt(w: IPointData) {
    this.begin()
    if (toggleArea(this.target!, this.inner(w))) {
      this.onWrite?.()
      this.end()
    } else this.snap = null
    this.emit()
  }

  // -- pen ------------------------------------------------------------------------------------------------------------

  /** Pen press at a world point (also used to start a path from outside, see session.ts). */
  penDown(w: IPointData, e?: { shiftKey?: boolean }) {
    if (!this.target) return
    this.begin()
    this.segs.clear()
    let p = this.inner(w)
    if (this.drawing) {
      const c = this.cs[this.drawing.c]
      const first = c.nodes[0]
      const fw = this.world(first)
      if (c.nodes.length > 1 && Math.hypot(fw.x - w.x, fw.y - w.y) <= NODE_R) {
        c.closed = true
        this.sel = new Set([key(this.drawing.c, 0)])
        this.drag = { kind: 'pen-handle', c: this.drawing.c, i: 0, closing: true }
        return this.write()
      }
      const last = c.nodes[c.nodes.length - 1]
      if (e?.shiftKey) p = snap45(last, p)
      else if (this.snapper) p = this.snapper(p, this.cs.flatMap((k) => k.nodes))
      c.nodes.push(G.node(p.x, p.y))
      const i = c.nodes.length - 1
      this.sel = new Set([key(this.drawing.c, i)])
      this.drag = { kind: 'pen-handle', c: this.drawing.c, i, closing: false }
      return this.write()
    }
    // Continue an open path from either end.
    const hitN = this.hitNode(w)
    if (hitN) {
      const [ci, i] = hitN
      const c = this.cs[ci]
      if (!c.closed && (i === 0 || i === c.nodes.length - 1)) {
        if (i === 0 && c.nodes.length > 1) reverse(c)
        this.drawing = { c: ci }
        this.sel = new Set([key(ci, c.nodes.length - 1)])
        this.end()
        return this.emit()
      }
      this.sel = new Set([key(ci, i)])
      this.end()
      return this.emit()
    }
    const line = this.hitLine(w)
    if (line) {
      const i = G.insertNode(this.cs[line.contour], line.curve, line.t)
      this.sel = new Set([key(line.contour, i)])
      this.write()
      return this.end()
    }
    if (this.snapper) p = this.snapper(p, this.cs.flatMap((k) => k.nodes))
    this.cs.push({ closed: false, nodes: [G.node(p.x, p.y)] })
    const ci = this.cs.length - 1
    this.drawing = { c: ci }
    this.sel = new Set([key(ci, 0)])
    this.drag = { kind: 'pen-handle', c: ci, i: 0, closing: false }
    this.write()
  }

  /** End the path being drawn (a single point is dropped). */
  finishDrawing() {
    if (!this.drawing) return false
    const c = this.cs[this.drawing.c]
    this.drawing = null
    if (c && c.nodes.length < 2) {
      this.cs.splice(this.cs.indexOf(c), 1)
      this.clearSel()
      if (this.target) this.write()
    }
    this.emit()
    this.onPenDone?.()
    return true
  }

  // -- commands ------------------------------------------------------------------------------------------------------

  selectAll() {
    this.segs.clear()
    this.sel = new Set(this.cs.flatMap((c, ci) => c.nodes.map((_, i) => key(ci, i))))
    this.emit()
  }

  private selectIn(test: (q: IPointData) => boolean, add: boolean) {
    const base = add ? new Set(this.sel) : new Set<string>()
    if (!add) this.segs.clear()
    this.cs.forEach((c, ci) => c.nodes.forEach((n, i) => test(this.world(n)) && base.add(key(ci, i))))
    this.sel = base
  }

  nudge(dx: number, dy: number) {
    const m = this.moving()
    if (!m.size) return
    this.step(() => {
      for (const k of m) {
        const n = this.nodeAt(k)
        if (n) (n.x += dx), (n.y += dy)
      }
    })
  }

  /** Remove the selected segments, and the selected points with the segments at them: the path breaks there (Figma's
   *  Delete). `heal`: the points' neighbours are joined up instead (Shift+Delete). A piece left with fewer than two
   *  points goes. Returns false when nothing is left. */
  deleteSelected(heal = false) {
    if (!this.sel.size && !this.segs.size) return true
    // Points by identity: cutting the segments first renumbers them.
    const drop = new Set([...this.sel].map((k) => this.nodeAt(k)).filter((n): n is VNode => !!n))
    this.step(() => {
      if (this.segs.size) this.cs = cut(this.cs, () => false, (c, i) => this.segs.has(key(c, i)))
      if (heal) {
        this.cs = this.cs.map((c) => ({ closed: c.closed, nodes: c.nodes.filter((n) => !drop.has(n)) })).filter((c) => c.nodes.length >= 2)
        for (const c of this.cs) if (c.nodes.length < 3) c.closed = false
      } else if (drop.size) this.cs = cut(this.cs, (n) => drop.has(n), () => false)
      this.clearSel()
    })
    return this.cs.length > 0
  }

  tab(back: boolean) {
    const all = this.cs.flatMap((c, ci) => c.nodes.map((_, i) => key(ci, i)))
    if (!all.length) return
    const cur = this.sel.size ? all.indexOf([...this.sel][this.sel.size - 1]) : -1
    const next = cur < 0 ? 0 : (cur + (back ? -1 : 1) + all.length) % all.length
    this.segs.clear()
    this.sel = new Set([all[next]])
    this.emit()
  }

  setMirror(m: Mirror) {
    if (!this.sel.size) return
    this.step(() => {
      for (const k of this.sel) {
        const [c, i] = unkey(k)
        if (this.cs[c]?.nodes[i]) setCorner(this.cs[c], i, m)
      }
    })
  }

  /** Corner radius of the selected points, live while typing; radiusDone() makes it one undo step. */
  setRadius(r: number) {
    if (!this.sel.size || !this.target) return
    if (!this.snap) this.begin()
    for (const k of this.sel) {
      const n = this.nodeAt(k)
      if (n) n.r = Math.max(0, r)
    }
    this.write()
  }

  radiusDone() {
    this.end()
  }

  /** Corner smoothing of the edited path (0-1). */
  get smoothing() {
    return Number(this.target?.data?.smooth) || 0
  }

  /** Join two selected open ends (of one path: close it; of two: make them one). */
  join() {
    const ends = [...this.sel].map(unkey).filter(([c, i]) => !this.cs[c].closed && (i === 0 || i === this.cs[c].nodes.length - 1))
    if (ends.length !== 2) return false
    const [[ca, ia], [cb, ib]] = ends
    this.step(() => {
      if (ca === cb) {
        if (ia === ib) return
        const c = this.cs[ca]
        c.closed = true
        // Ends on the same spot become one point.
        const first = c.nodes[0]
        const last = c.nodes[c.nodes.length - 1]
        if (c.nodes.length > 2 && samePlace(first, last)) {
          first.ix = last.ix
          first.iy = last.iy
          c.nodes.pop()
        }
        this.clearSel()
        return
      }
      const a = this.cs[ca]
      const b = this.cs[cb]
      // a must end at the joint and b start there.
      if (ia === 0) reverse(a)
      if (ib !== 0) reverse(b)
      const end = a.nodes[a.nodes.length - 1]
      if (samePlace(end, b.nodes[0])) {
        b.nodes[0].ix = end.ix
        b.nodes[0].iy = end.iy
        a.nodes.pop()
      }
      a.nodes.push(...b.nodes)
      this.cs.splice(cb, 1)
      this.clearSel()
    })
    return true
  }

  /** Cut the outline at the selected points: a closed path opens there, an open one splits in two. */
  split() {
    const picked = [...this.sel].map(unkey).sort((x, y) => y[0] - x[0] || y[1] - x[1])
    if (!picked.length) return
    this.step(() => {
      for (const [ci, i] of picked) {
        const c = this.cs[ci]
        if (!c) continue
        if (c.closed) {
          const nodes = [...c.nodes.slice(i), ...c.nodes.slice(0, i), { ...c.nodes[i] }]
          nodes[0] = { ...nodes[0], ix: 0, iy: 0 }
          nodes[nodes.length - 1] = { ...nodes[nodes.length - 1], ox: 0, oy: 0 }
          this.cs[ci] = { closed: false, nodes }
        } else if (i > 0 && i < c.nodes.length - 1) {
          const head = { closed: false, nodes: c.nodes.slice(0, i + 1).map((n) => ({ ...n })) }
          const tail = { closed: false, nodes: c.nodes.slice(i).map((n) => ({ ...n })) }
          head.nodes[head.nodes.length - 1].ox = head.nodes[head.nodes.length - 1].oy = 0
          tail.nodes[0].ix = tail.nodes[0].iy = 0
          this.cs.splice(ci, 1, head, tail)
        }
      }
      this.clearSel()
    })
  }

  /** Keys while editing points; true when handled. */
  key(e: KeyboardEvent): boolean {
    if (!this.target) return false
    this.resync()
    const mod = e.ctrlKey || e.metaKey
    const k = e.key
    if (k === 'Escape' || k === 'Enter') {
      if (this.finishDrawing()) return true
      if (this.lasso && k === 'Escape') return this.toggleLasso(), true
      if (this.mode === 'bucket' && k === 'Escape') return this.setMode('move'), true
      this.close()
      return true
    }
    if (k === 'Delete' || k === 'Backspace') {
      if (this.drawing) {
        const c = this.cs[this.drawing.c]
        this.step(() => {
          c.nodes.pop()
          if (c.nodes.length) this.sel = new Set([key(this.drawing!.c, c.nodes.length - 1)])
        })
        if (!c.nodes.length) this.finishDrawing()
        return true
      }
      if (!this.deleteSelected(e.shiftKey)) this.close()
      return true
    }
    if (k.startsWith('Arrow')) {
      const d = (e.shiftKey ? 10 : 1) * (this.px > 1 ? this.px : 1)
      this.nudge(k === 'ArrowLeft' ? -d : k === 'ArrowRight' ? d : 0, k === 'ArrowUp' ? -d : k === 'ArrowDown' ? d : 0)
      return true
    }
    if (k === 'Tab') return this.tab(e.shiftKey), true
    if (mod && k.toLowerCase() === 'a') return this.selectAll(), true
    if (mod && k.toLowerCase() === 'j') return this.join(), true
    if (!mod && !e.altKey && k.toLowerCase() === 'q') return this.toggleLasso(), true
    if (!mod && !e.altKey && !e.shiftKey && k.toLowerCase() === 'k') return this.setMode(this.mode === 'bucket' ? 'move' : 'bucket'), true
    return false
  }
}

/** Move one handle; the other follows the point's mirror mode (`free`: break it). */
function setHandle(n: VNode, which: 'in' | 'out', hx: number, hy: number, free: boolean) {
  if (which === 'in') (n.ix = hx), (n.iy = hy)
  else (n.ox = hx), (n.oy = hy)
  if (free) return void (n.mirror = 'none')
  if (n.mirror === 'none') return
  const l = Math.hypot(hx, hy) || 1
  const other = which === 'in' ? Math.hypot(n.ox, n.oy) : Math.hypot(n.ix, n.iy)
  const len = n.mirror === 'all' ? l : other
  if (!other && n.mirror === 'angle') return
  const ox = (-hx / l) * len
  const oy = (-hy / l) * len
  if (which === 'in') (n.ox = ox), (n.oy = oy)
  else (n.ix = ox), (n.iy = oy)
}

/** Give point i a mirror mode. Aligned or mirrored on a point short of a handle makes it smooth: handles along the line
 *  through its neighbours (or the one it has), a third of the way to each neighbour. */
function setCorner(c: Contour, i: number, m: Mirror) {
  const n = c.nodes[i]
  n.mirror = m
  if (m === 'none') return
  if (G.hasIn(n) && G.hasOut(n)) {
    // Line the incoming handle up with the outgoing one.
    const lo = Math.hypot(n.ox, n.oy)
    const li = m === 'all' ? lo : Math.hypot(n.ix, n.iy)
    n.ix = (-n.ox / lo) * li
    n.iy = (-n.oy / lo) * li
    return
  }
  const len = c.nodes.length
  const prev = i > 0 || c.closed ? c.nodes[(i - 1 + len) % len] : null
  const next = i < len - 1 || c.closed ? c.nodes[(i + 1) % len] : null
  const third = (q: VNode | null) => (q && q !== n ? Math.hypot(q.x - n.x, q.y - n.y) / 3 : 0)
  let li = third(prev) || third(next)
  let lo = third(next) || third(prev)
  let tx: number
  let ty: number
  if (G.hasOut(n)) [tx, ty, lo] = [n.ox, n.oy, Math.hypot(n.ox, n.oy)]
  else if (G.hasIn(n)) [tx, ty, li] = [-n.ix, -n.iy, Math.hypot(n.ix, n.iy)]
  else {
    const a = prev ?? n
    const b = next ?? n
    ;[tx, ty] = [b.x - a.x, b.y - a.y]
  }
  const tl = Math.hypot(tx, ty)
  if (!tl || !(li || lo)) return
  if (m === 'all') li = lo = G.hasOut(n) ? lo : G.hasIn(n) ? li : (li + lo) / 2
  ;[tx, ty] = [tx / tl, ty / tl]
  Object.assign(n, { ix: -tx * li, iy: -ty * li, ox: tx * lo, oy: ty * lo })
}

/** Ctrl+click on a point: straight (or one handle) → mirrored → aligned → broken → straight. */
function cycleCorner(c: Contour, i: number) {
  const n = c.nodes[i]
  if (!G.hasIn(n) || !G.hasOut(n)) return setCorner(c, i, 'all')
  if (n.mirror === 'all') return setCorner(c, i, 'angle')
  if (n.mirror === 'angle') return setCorner(c, i, 'none')
  Object.assign(n, { ix: 0, iy: 0, ox: 0, oy: 0, mirror: 'none' })
}

/** What is left when some points (with the segments at them) and some segments (segment i of contour c runs from its
 *  point i to the next) go: each unbroken run becomes an open contour, its loose ends without handles; a closed contour
 *  that loses nothing stays closed. Runs of a single point go. Points are kept by identity. */
function cut(cs: Contour[], dropNode: (n: VNode) => boolean, dropSeg: (c: number, i: number) => boolean): Contour[] {
  const out: Contour[] = []
  cs.forEach((c, ci) => {
    const n = c.nodes.length
    const segs = c.closed ? n : n - 1
    const keep = (j: number) => j < segs && !dropSeg(ci, j) && !dropNode(c.nodes[j]) && !dropNode(c.nodes[(j + 1) % n])
    let broken = -1
    for (let j = 0; j < segs && broken < 0; j++) if (!keep(j)) broken = j
    if (broken < 0 && c.nodes.every((p) => !dropNode(p))) return void out.push(c)
    let run: VNode[] = []
    const flush = () => {
      if (run.length >= 2) {
        const [a, z] = [run[0], run[run.length - 1]]
        a.ix = a.iy = 0
        z.ox = z.oy = 0
        out.push({ closed: false, nodes: run })
      }
      run = []
    }
    // A closed contour is walked from just after a break, so no run wraps round.
    const start = c.closed && broken >= 0 ? (broken + 1) % n : 0
    for (let k = 0; k < n; k++) {
      const j = (start + k) % n
      if (dropNode(c.nodes[j])) {
        flush()
        continue
      }
      run.push(c.nodes[j])
      if (!keep(j)) flush()
    }
    flush()
  })
  return out
}

const samePlace = (a: VNode, b: VNode) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6

function reverse(c: Contour) {
  c.nodes.reverse()
  for (const n of c.nodes) [n.ix, n.iy, n.ox, n.oy] = [n.ox, n.oy, n.ix, n.iy]
}

function snap45(from: IPointData, p: IPointData): IPointData {
  const dx = p.x - from.x
  const dy = p.y - from.y
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  const l = Math.hypot(dx, dy)
  return { x: from.x + Math.cos(a) * l, y: from.y + Math.sin(a) * l }
}

function inPolygon(q: IPointData, pts: IPointData[]) {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]
    const b = pts[j]
    if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}
