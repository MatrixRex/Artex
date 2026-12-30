// Leafer spike: vector shapes, boolean ops (Paper.js as the geometry engine) and node editing as a Leafer InnerEditor.
// Every vector shape is a Leafer Path; double-click one to edit its anchors and bezier handles in place.
import paper from 'paper'
import { DragEvent, Ellipse, Group, InnerEditor, KeyEvent, Line, Path, PointerEvent, type App, type IPointData, type IUI } from 'leafer-editor'

paper.setup(document.createElement('canvas'))

export type ShapeKind = 'rect' | 'ellipse' | 'star'
export type BoolOp = 'unite' | 'subtract' | 'intersect' | 'exclude'

const FILLS = ['#4f8cff', '#ffb547', '#3ecf8e', '#c77dff', '#ff6b6b']
let fillIndex = 0

function shapeData(kind: ShapeKind, w: number, h: number) {
  const r = new paper.Rectangle(0, 0, Math.max(1, w), Math.max(1, h))
  const opts = { insert: false } as const
  const p =
    kind === 'rect'
      ? new paper.Path.Rectangle({ rectangle: r, radius: 0, ...opts })
      : kind === 'ellipse'
        ? new paper.Path.Ellipse({ rectangle: r, ...opts })
        : new paper.Path.Star({ center: r.center, points: 5, radius1: Math.min(w, h) / 2, radius2: Math.min(w, h) / 4.6, ...opts })
  return p.pathData
}

/** A new vector shape dragged out from `a`; call update while dragging. */
export function startShape(app: App, kind: ShapeKind, a: IPointData) {
  const path = new Path({ x: a.x, y: a.y, path: shapeData(kind, 1, 1), fill: FILLS[fillIndex++ % FILLS.length], stroke: '#0b0c0e', strokeWidth: 1.5, editable: true, data: { vector: true } })
  app.tree.add(path)
  return {
    path,
    update(b: IPointData) {
      path.set({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), path: shapeData(kind, Math.abs(b.x - a.x), Math.abs(b.y - a.y)) })
    },
  }
}

export const isVector = (ui: IUI) => ui.tag === 'Path' && !!ui.data?.vector

/** A Leafer path as a Paper.js item in its parent's coordinates. */
function toPaper(ui: IUI) {
  const item = new paper.CompoundPath({ pathData: ui.getPathString(true), insert: false })
  const m = ui.localTransform
  item.transform(new paper.Matrix(m.a, m.b, m.c, m.d, m.e, m.f))
  return item
}

/** Combine the selected vector shapes (in selection order: the first is the base) into one new path. */
export function booleanOp(app: App, list: IUI[], op: BoolOp): Path | null {
  const shapes = list.filter(isVector)
  if (shapes.length < 2) return null
  let acc: paper.PathItem = toPaper(shapes[0])
  for (const s of shapes.slice(1)) acc = acc[op](toPaper(s), { insert: false })
  const base = shapes[0]
  const result = new Path({ path: acc.pathData, fill: base.fill, stroke: base.stroke, strokeWidth: base.strokeWidth, editable: true, data: { vector: true } })
  const parent = base.parent ?? app.tree
  parent.addAt(result, parent.children.indexOf(base))
  for (const s of shapes) s.remove()
  return result
}

// -- node editing -----------------------------------------------------------------------------------------------

const ANCHOR = 9
const HANDLE = 7

/** Node editor for vector paths: drag anchors and handles, double-click the outline to add a point, Alt+click an anchor to
 *  switch corner/smooth, Delete removes the selected anchor, Esc leaves. Registered under Leafer's default inner-editor
 *  name, so double-clicking any path opens it. */
export class PathNodeEditor extends InnerEditor {
  override get tag() {
    return 'PathEditor'
  }

  private model: paper.CompoundPath | null = null
  private selected: paper.Segment | null = null
  private outline = new Path({ stroke: '#4f8cff', strokeWidth: 1.5, hittable: false })
  private handles = new Group()
  private keyId: unknown = null
  /** The double-tap that opened the editor also bubbles up to the app: ignore it. */
  private openedAt = 0

  private get target() {
    return this.editTarget as Path
  }

  override onLoad() {
    this.openedAt = performance.now()
    this.model = new paper.CompoundPath({ pathData: this.target.getPathString(true), insert: false })
    this.view.add([this.outline, this.handles])
    this.editor.add(this.view)
    this.editBox.visible = false
    this.eventIds = [this.editor.app.on_(PointerEvent.DOUBLE_TAP, this.onDoubleTap, this)]
    this.keyId = this.editor.app.on_(KeyEvent.DOWN, this.onKey, this)
    this.draw()
  }

  override onUpdate() {
    this.draw()
  }

  override onUnload() {
    this.editBox.visible = true
    this.editor.app.off_(this.keyId as never)
    this.editor.off_(this.eventIds)
    this.eventIds = []
    this.view.remove()
    this.handles.clear()
    this.model = null
    this.selected = null
  }

  private world(p: paper.Point): IPointData {
    return this.target.getWorldPoint({ x: p.x, y: p.y })
  }

  private inner(e: { x: number; y: number }) {
    const p = this.target.getInnerPoint({ x: e.x, y: e.y })
    return new paper.Point(p.x, p.y)
  }

  private commit() {
    this.target.path = this.model!.pathData
    this.draw()
  }

  private drawOutline() {
    const m = this.target.worldTransform
    const pathWorld = this.model!.clone({ insert: false }) as paper.CompoundPath
    pathWorld.transform(new paper.Matrix(m.a, m.b, m.c, m.d, m.e, m.f))
    this.outline.path = pathWorld.pathData
  }

  private draw() {
    if (!this.model) return
    this.drawOutline()
    this.handles.clear()
    for (const child of this.model.children as paper.Path[]) {
      for (const seg of child.segments) {
        const a = this.world(seg.point)
        const show = seg === this.selected || seg.previous === this.selected || seg.next === this.selected || !this.selected
        for (const which of ['handleIn', 'handleOut'] as const) {
          if (!show || seg[which].isZero()) continue
          const h = this.world(seg.point.add(seg[which]))
          this.handles.add(new Line({ points: [a.x, a.y, h.x, h.y], stroke: '#4f8cff', strokeWidth: 1, hittable: false }))
          this.handles.add(this.dot(h, HANDLE, '#ffffff', (e) => {
            seg[which] = this.inner(e).subtract(seg.point)
            // Smooth points keep the opposite handle in line (Figma's "mirror angle").
            const other = which === 'handleIn' ? 'handleOut' : 'handleIn'
            if (!seg[other].isZero() && !e.altKey) seg[other] = seg[which].normalize(-seg[other].length)
          }))
        }
        const dot = this.dot(a, ANCHOR, seg === this.selected ? '#4f8cff' : '#ffffff', (e) => (seg.point = this.inner(e)))
        dot.on(PointerEvent.TAP, (e: PointerEvent) => {
          if (e.altKey) this.toggleSmooth(seg)
          this.selected = seg
          this.draw()
        })
        this.handles.add(dot)
      }
    }
  }

  private dot(p: IPointData, size: number, fill: string, move: (e: DragEvent) => void) {
    const d = new Ellipse({ x: p.x - size / 2, y: p.y - size / 2, width: size, height: size, fill, stroke: '#4f8cff', strokeWidth: 1.5, cursor: 'pointer' })
    d.on(DragEvent.DRAG, (e: DragEvent) => {
      e.stop()
      move(e)
      this.target.path = this.model!.pathData
      this.drawOutline()
      d.set({ x: e.x - size / 2, y: e.y - size / 2 })
    })
    d.on(DragEvent.END, () => this.commit())
    return d
  }

  private toggleSmooth(seg: paper.Segment) {
    if (seg.handleIn.isZero() && seg.handleOut.isZero()) seg.smooth({ type: 'catmull-rom' })
    else seg.clearHandles()
    this.commit()
  }

  private onDoubleTap(e: PointerEvent) {
    if (!this.model || performance.now() - this.openedAt < 100) return
    const p = this.inner(e)
    const loc = this.model.getNearestLocation(p)
    const tolerance = 8 / Math.abs(this.target.worldTransform.scaleX || 1)
    if (!loc || loc.point.getDistance(p) > tolerance) return this.editor.closeInnerEditor()
    e.stop()
    const seg = (loc.path as paper.Path).divideAt(loc) ? (loc.path as paper.Path).segments[loc.index + 1] : null
    this.selected = seg
    this.commit()
  }

  private onKey(e: KeyEvent) {
    if (e.code === 'Escape') this.editor.closeInnerEditor()
    else if ((e.code === 'Delete' || e.code === 'Backspace') && this.selected) {
      const path = this.selected.path
      if (path.segments.length > 2) this.selected.remove()
      this.selected = null
      this.commit()
    }
  }
}

PathNodeEditor.registerInnerEditor()
