/** Drawing tools on the Leafer board: marks (Annotate and text), frames, the eraser and the hand; the vector tools
 *  (pen, pencil, shapes) are vector/session.ts. A mark is drawn only over an image or vector card's picture, into the
 *  card's drawing layer; anywhere else the mark tools do nothing. The annotate tools (marker, arrow mark) stay on after a stroke and keep
 *  the selected cards selected; a mark on a card selects that card. The other tools hand back to Select with the new
 *  shape selected (as in tldraw). Each new shape is one undo step. */
import type { ComponentType } from 'react'
import { create } from 'zustand'
import { PointerEvent, type App, type IPointData, type IUI, type Line } from 'leafer-editor'
import { DEFAULT_STYLE, createMark, isMark, kindOf, type MarkKind, type MarkStyle } from './marks'
import type { LeaferSync } from './sync'
import { cardOf } from './sync'
import { useEdit } from './vector/pathEditor'
import { isShapeTool } from './vector/state'
import { api } from '../lib/api'
import { studio, useStudio } from '../studio/store'

export type Tool = 'select' | 'hand' | 'draw' | 'markArrow' | 'arrow' | 'text' | 'rect' | 'ellipse' | 'frame' | 'eraser' | 'pen' | 'pencil' | 'polygon' | 'star' | 'line'
  // Region tools in an open vector card (vector/regionTools.ts).
  | 'builder' | 'cut' | 'pathEraser'
  // Width points of variable width strokes in an open vector card (vector/widths.ts).
  | 'width'
  // Painting on a card's paint layers (paint/controller.ts).
  | 'paint'
  // A new empty card (kinds/empty.tsx).
  | 'card'

/** Annotate: the tools whose marks are notes for the AI (docs/ui-redesign.md §3.2). */
export const ANNOTATE_TOOLS: Tool[] = ['draw', 'markArrow', 'eraser']
/** Tools that use the mark style (the context bar shows it for them). The vector tools have their own fill and stroke
 *  (vector/nextStyle.ts). */
export const MARK_TOOLS: Tool[] = ['draw', 'markArrow', 'text']

const KIND: Partial<Record<Tool, MarkKind>> = { draw: 'pen', markArrow: 'arrow', text: 'text' }
/** The cards marks can be drawn on (anywhere else the mark tools do nothing). */
const NOTE_KINDS = ['image', 'vector']

/** A tool in a tool strip: `keys` as people read them ("P", "Shift+P"; also what the key handler matches), `slot` the
 *  family it is grouped in (one button with a flyout), `group` the strip's section the slot is in. */
export interface ToolDef {
  id: Tool
  icon: ComponentType<{ className?: string }>
  name: string
  keys?: string
  hint?: string
  slot: string
  group?: string
}

/** The slots of a strip in order, each with its tools (the first is the default). */
export function slotsOf<T extends { slot: string }>(list: T[]) {
  const slots: { id: string; tools: T[] }[] = []
  for (const t of list) {
    const s = slots.find((x) => x.id === t.slot)
    if (s) s.tools.push(t)
    else slots.push({ id: t.slot, tools: [t] })
  }
  return slots
}

/** The tool in `list` a key press picks (letters only, with or without Shift). */
export function toolForKey<T extends { keys?: string }>(e: KeyboardEvent, list: T[]) {
  if (e.ctrlKey || e.metaKey || e.altKey || !/^Key[A-Z]$/.test(e.code)) return null
  const combo = `${e.shiftKey ? 'Shift+' : ''}${e.code.slice(3)}`
  return list.find((t) => t.keys === combo) ?? null
}

export const useTools = create<{ tool: Tool; style: MarkStyle }>(() => ({ tool: 'select', style: { ...DEFAULT_STYLE } }))

interface Gesture {
  tool: Tool
  el?: IUI
  parent?: IUI
  start: IPointData
  /** Start in the parent's coordinates. */
  local: IPointData
  last?: IPointData
  erased?: Set<IUI>
  /** Marker and arrow: the pen on its rope, the points it has left (parent coordinates), the pointer, and Shift. */
  brush?: IPointData
  trail?: number[]
  cursor?: IPointData
  straight?: boolean
}

/** Marker and arrow strokes are smoothed: the pen trails the pointer on a rope this long (screen px) and only moves
 *  when the pointer pulls it, leaves a point every STEP_PX, and the points are then averaged SMOOTH_PASSES times. */
const ROPE_PX = 14
const STEP_PX = 3
const SMOOTH_PASSES = 6

/** Each inner point moved towards its neighbours' average, `passes` times; the ends stay put. */
function smoothed(pts: number[], passes: number) {
  let a = pts
  for (let k = 0; k < passes; k++) {
    const b = a.slice()
    for (let i = 2; i + 2 < a.length; i += 2) {
      b[i] = (a[i - 2] + 2 * a[i] + a[i + 2]) / 4
      b[i + 1] = (a[i - 1] + 2 * a[i + 1] + a[i + 3]) / 4
    }
    a = b
  }
  return a
}

/** Distance from a point to the polyline `pts` (flat x,y list). */
function distToPolyline(p: IPointData, pts: number[]) {
  let best = Infinity
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], ay = pts[i + 1], bx = pts[i + 2], by = pts[i + 3]
    const dx = bx - ax, dy = by - ay
    const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / (dx * dx + dy * dy))) : 0
    best = Math.min(best, Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy)))
  }
  return best
}

/** Is a mark under a world point (lines by distance to the stroke, the rest by their box)? */
export function hitsMark(ui: IUI, world: IPointData, slackPx: number) {
  const k = kindOf(ui)
  if (k === 'pen' || k === 'arrow') {
    const p = ui.getInnerPoint(world)
    const scale = Math.abs(ui.worldTransform.scaleX) || 1
    return distToPolyline(p, ((ui as Line).points as number[]) ?? []) <= ((ui.strokeWidth as number) ?? 2) / 2 + slackPx / scale
  }
  const b = ui.getBounds('box', 'world')
  return world.x >= b.x && world.y >= b.y && world.x <= b.x + b.width && world.y <= b.y + b.height
}

export class Tools {
  private g: Gesture | null = null
  /** An annotate tool is on: the cards selected (studio.selected) stay the edit target while the editor's own
   *  selection is off, and a mark drawn on a card selects that card. */
  private holding = false
  private offs: () => void

  constructor(
    private app: App,
    private sync: LeaferSync,
  ) {
    const ids = [app.on_(PointerEvent.DOWN, this.down, this), app.on_(PointerEvent.MOVE, this.move, this), app.on_(PointerEvent.UP, this.up, this)]
    // Shift pressed or let go mid stroke straightens or bends it without waiting for the pointer to move.
    const shift = (e: KeyboardEvent) => {
      if (e.key !== 'Shift' || !this.g?.trail) return
      this.g.straight = e.shiftKey
      this.stroke(this.g)
    }
    window.addEventListener('keydown', shift)
    window.addEventListener('keyup', shift)
    // The board is never an opened group. Leafer opens the parent of what it selects when that parent's hitChildren is
    // off (the board's is, under any tool but Select) and closes it, hitChildren off, once nothing is selected: Select
    // was left unable to pick anything until the tool was changed.
    const openGroup = app.editor.openGroup.bind(app.editor)
    app.editor.openGroup = (group) => void (group !== app.tree && openGroup(group))
    this.offs = () => {
      app.off_(ids)
      window.removeEventListener('keydown', shift)
      window.removeEventListener('keyup', shift)
    }
    this.apply(useTools.getState().tool)
  }

  dispose() {
    this.offs()
  }

  /** Cards stay selected while an annotate tool is on (the canvas leaves studio.selected alone then). */
  get holdsSelection() {
    return this.holding
  }

  /** Drawing, erasing or panning right now. */
  get busy() {
    return !!this.g
  }

  set(tool: Tool) {
    useTools.setState({ tool })
    this.apply(tool)
  }

  /** Hit testing and the cursor for the current tool (after point editing, which turns them off, ends). */
  refresh() {
    this.apply(useTools.getState().tool)
  }

  private apply(tool: Tool) {
    // Vector point editing owns the pointer (vector/session.ts).
    const select = tool === 'select' && !useEdit.getState().open
    const annotate = ANNOTATE_TOOLS.includes(tool)
    if (annotate) this.holding = true
    if (!select) this.app.editor.cancel()
    if (!annotate && this.holding) {
      this.holding = false
      // Back to Select: the held cards are selected on the board again.
      if (select) {
        const cards = studio.get().selected.map((id) => this.sync.cards.get(id)).filter((c) => !!c)
        if (cards.length) this.app.editor.select(cards)
        else this.app.editor.cancel()
      } else studio.set({ selected: [] })
    }
    this.app.editor.hittable = select
    this.app.tree.hitChildren = select
    this.app.cursor = tool === 'hand' ? 'grab' : select ? 'auto' : 'crosshair'
  }

  /** Where a new mark goes: the drawing layer of the image or vector card under the point (null: none there, no mark). */
  private target(page: IPointData, world: IPointData) {
    const card = this.sync.cardAt(page.x, page.y)
    if (!card || !NOTE_KINDS.includes(card.stack.kind)) return null
    return { parent: card.marks as IUI, local: card.marks.getInnerPoint(world) }
  }

  private down(e: PointerEvent) {
    const tool = useTools.getState().tool
    // Pen, pencil and the shapes are the vector tools: they draw in a vector card (vector/session.ts).
    if (tool === 'select' || tool === 'pen' || tool === 'pencil' || isShapeTool(tool) || e.middle || e.right) return
    if (!KIND[tool] && tool !== 'hand' && tool !== 'eraser' && tool !== 'frame' && tool !== 'card') return
    const page = e.getPagePoint()
    const world = { x: e.x, y: e.y }
    if (tool === 'hand') return void (this.g = { tool, start: world, local: world, last: world })
    if (tool === 'eraser') {
      this.g = { tool, start: page, local: page, erased: new Set() }
      return this.erase(world)
    }
    if (tool === 'frame' || tool === 'card') return void (this.g = { tool, start: page, local: page })
    const at = this.target(page, world)
    if (!at) return
    const { parent, local } = at
    const el = createMark(KIND[tool]!, local.x, local.y, useTools.getState().style)
    ;(parent as unknown as { add(ui: IUI): void }).add(el)
    this.g = { tool, el, parent, start: page, local }
    if (tool === 'draw' || tool === 'markArrow') Object.assign(this.g, { brush: local, trail: [local.x, local.y], cursor: local, straight: e.shiftKey })
  }

  private move(e: PointerEvent) {
    const g = this.g
    if (!g) return
    const world = { x: e.x, y: e.y }
    if (g.tool === 'hand') {
      this.app.tree.zoomLayer.move(world.x - g.last!.x, world.y - g.last!.y)
      g.last = world
      return
    }
    if (g.tool === 'eraser') return this.erase(world)
    if (g.tool === 'frame' || g.tool === 'card' || !g.el) return
    const p = g.parent === this.app.tree ? e.getPagePoint() : g.parent!.getInnerPoint(world)
    if (!g.trail) return
    g.cursor = p
    g.straight = e.shiftKey
    // The pointer pulls the pen along on its rope; the pen leaves a point every step.
    const scale = Math.abs(g.parent!.worldTransform.scaleX) || 1
    const rope = ROPE_PX / scale
    const b = g.brush!
    const d = Math.hypot(p.x - b.x, p.y - b.y)
    if (d > rope) {
      const brush = { x: p.x - ((p.x - b.x) / d) * rope, y: p.y - ((p.y - b.y) / d) * rope }
      g.brush = brush
      const t = g.trail
      if (Math.hypot(brush.x - t[t.length - 2], brush.y - t[t.length - 1]) >= STEP_PX / scale) t.push(brush.x, brush.y)
    }
    this.stroke(g)
  }

  /** Show a marker or arrow stroke: smoothed through the pen's points (an arrow ends at the pointer, its head where
   *  you aim; a marker catches up with it when let go), or with Shift a straight line from the start to the pointer. */
  private stroke(g: Gesture, done = false) {
    const el = g.el as Line
    const c = g.cursor!
    if (g.straight) return void (el.points = [g.local.x, g.local.y, c.x, c.y])
    const pts = g.tool === 'markArrow' || done ? [...g.trail!, c.x, c.y] : g.trail!.slice()
    el.points = pts.length < 4 ? [pts[0], pts[1], pts[0], pts[1]] : smoothed(pts, SMOOTH_PASSES)
  }

  private up(e: PointerEvent) {
    const g = this.g
    this.g = null
    if (!g) return
    if (g.tool === 'hand') return
    if (g.tool === 'eraser') {
      const gone = [...(g.erased ?? [])]
      if (!gone.length) return
      for (const m of gone) {
        const { opacityBefore, ...data } = m.data ?? {}
        m.opacity = (opacityBefore as number) ?? 1
        m.data = data
      }
      const owners = gone.map((m) => cardOf(m))
      this.sync.history.record(gone, () => gone.forEach((m) => m.remove()))
      for (const c of new Set(owners)) c ? this.sync.touchLayer(c) : this.sync.touchFree()
      return
    }
    if (g.tool === 'card') {
      // A drag: a card of that shape, 1024 px on its long side; a click: 1024 × 1024 centred there.
      const p = e.getPagePoint()
      const w = Math.abs(p.x - g.start.x)
      const h = Math.abs(p.y - g.start.y)
      const drag = w >= 10 && h >= 10
      const long = Math.max(w, h)
      const size = drag ? { w: Math.max(16, Math.round((1024 * w) / long)), h: Math.max(16, Math.round((1024 * h) / long)) } : { w: 1024, h: 1024 }
      const rect = drag ? { x: Math.min(g.start.x, p.x), y: Math.min(g.start.y, p.y), w, h } : { x: g.start.x - 145, y: g.start.y - 145, w: 290, h: 290 }
      this.set('select')
      void api.newEmpty({ size, ...rect, label: 'Card' }).then(
        ({ id }) => this.selectWhenThere(id),
        (err) => studio.set({ error: (err as Error).message }),
      )
      return
    }
    if (g.tool === 'frame') {
      const p = e.getPagePoint()
      const w = Math.abs(p.x - g.start.x)
      const h = Math.abs(p.y - g.start.y)
      const frame = w < 10 || h < 10 ? this.sync.addFrame(g.start.x - 400, g.start.y - 300, 800, 600, 'Frame') : this.sync.addFrame(Math.min(g.start.x, p.x), Math.min(g.start.y, p.y), w, h, 'Frame')
      this.set('select')
      this.app.editor.select(frame)
      return
    }
    const el = g.el!
    const parent = g.parent!
    if (g.trail) {
      g.straight = e.shiftKey
      this.stroke(g, true)
      const pts = ((el as Line).points as number[]).map((v) => Math.round(v * 100) / 100)
      let reach = 0
      for (let i = 2; i < pts.length; i += 2) reach = Math.max(reach, Math.hypot(pts[i] - pts[0], pts[i + 1] - pts[1]))
      // A click without a drag: a dot for the marker, nothing for an arrow.
      if (reach < 4) {
        if (g.tool === 'markArrow') return el.remove()
        ;(el as Line).points = [pts[0], pts[1], pts[0] + 0.5, pts[1] + 0.5]
      } else (el as Line).points = pts
    }
    // One undo step: the shape appearing.
    el.remove()
    this.sync.history.record([el], () => (parent as unknown as { add(ui: IUI): void }).add(el))
    this.sync.touch(el)
    // A mark on a card selects the card: the next edit takes the marks with it.
    const owner = cardOf(el)
    if (owner && this.holding) studio.set({ selected: [owner.stack.id] })
    if (g.tool === 'draw' || g.tool === 'markArrow') return
    this.set('select')
    this.app.editor.select(el)
    if (g.tool === 'text') this.app.editor.openInnerEditor(el, true)
  }

  /** Select a card once the board has it (a card the server just made), then `then`. */
  selectWhenThere(id: string, then?: () => void) {
    const pick = () => {
      const c = this.sync.cards.get(id)
      if (c) {
        this.app.editor.select(c)
        then?.()
      }
      return !!c
    }
    if (pick()) return
    const unsub = useStudio.subscribe(() => pick() && unsub())
    setTimeout(unsub, 10000)
  }

  /** Marks under the eraser fade; they go when the pointer is released. */
  private erase(world: IPointData) {
    const g = this.g!
    const page = this.app.tree.getPagePoint(world)
    const card = this.sync.cardAt(page.x, page.y)
    const candidates = [...(card ? card.marks.children : []), ...this.sync.freeShapes()]
    for (const m of candidates) {
      if (!isMark(m) || g.erased!.has(m) || !hitsMark(m, world, 6)) continue
      g.erased!.add(m)
      m.data = { ...m.data, opacityBefore: m.opacity ?? 1 }
      m.opacity = 0.25
    }
  }
}
