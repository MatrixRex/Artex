// Leafer spike: the shell. Leafer draws the board; React draws the toolbar, the tool panel and an overlay that follows the
// selected card (the way the real app's card controls would work on a canvas renderer).
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App, EditorEvent, KeyEvent, Keyboard, PointerEvent, RenderEvent, type IUI } from 'leafer-editor'
import '../index.css'
import { type Card, cards, loadBoard, loadVersions, setBusy, showVersion, updateLod } from './board'
import { addTextMark, marksCount, save as saveMarks, seedMarks, startMark, swapIn, type Stroke } from './marks'
import { booleanOp, isVector, startShape, type BoolOp, type ShapeKind } from './vector'
import { type BrushSettings, ensurePaintLayer, paintLayerOf, setCloneSource, startStroke } from './paint'
import { meter, milestoneWhen, perfMode } from '../perf/meter'
import { PerfHud } from '../perf/PerfHud'
import type { Driver } from '../perf/auto'

// Perf harness (phase 0): ?perf shows the meter; marks on every 10th card (?marks=0 to skip); ?paint=K paint layers.
const params = new URLSearchParams(location.search)
const SEED_MARKS = perfMode && params.get('marks') !== '0'
const PAINT_LAYERS = Number(params.get('paint') || 0)

/** In perf mode the zoom range is tldraw's (5 %–800 %), so both canvases show the same cards at "fit". */
const ZOOM = { min: 0.05, max: 8 }
function fitView(app: App) {
  app.tree.zoom('fit', 40)
  const l = app.tree.zoomLayer
  const s = l.scaleX ?? 1
  if (!perfMode || s >= ZOOM.min) return
  const { width: w, height: h } = app.tree.canvas.bounds
  const px = (w / 2 - (l.x ?? 0)) / s
  const py = (h / 2 - (l.y ?? 0)) / s
  l.set({ scaleX: ZOOM.min, scaleY: ZOOM.min, x: w / 2 - px * ZOOM.min, y: h / 2 - py * ZOOM.min })
}

/** The auto runner's hooks into Leafer (zoom layer, editor selection, the paint engine). */
function leaferDriver(app: App): Driver {
  const list = () => [...cards.values()]
  const layer = () => app.tree.zoomLayer
  return {
    canvas: 'Leafer',
    n: () => cards.size,
    view: () => ({ w: app.tree.canvas.bounds.width, h: app.tree.canvas.bounds.height }),
    fit: () => fitView(app),
    zoom: () => layer().scaleX ?? 1,
    pan: (dx, dy) => layer().move(dx, dy),
    zoomAt: (z, cx, cy) => {
      const l = layer()
      const s = l.scaleX ?? 1
      const px = (cx - (l.x ?? 0)) / s
      const py = (cy - (l.y ?? 0)) / s
      l.set({ scaleX: z, scaleY: z, x: cx - px * z, y: cy - py * z })
    },
    selectCard: (i) => {
      const c = list()[i]
      if (!c) return null
      app.editor.select(c.group)
      return { x: c.group.x ?? 0, y: c.group.y ?? 0 }
    },
    moveCardTo: (i, x, y) => list()[i]?.group.set({ x, y }),
    selectRange: (from, count) => app.editor.select(list().slice(from, from + count).map((c) => c.group)),
    moveSelection: (dx, dy) => {
      for (const u of app.editor.list) u.set({ x: (u.x ?? 0) + dx, y: (u.y ?? 0) + dy })
    },
    clearSelection: () => app.editor.cancel(),
    paint: async () => {
      const card = list().find((c) => c.stack.image)
      const pl = card && (await ensurePaintLayer(card))
      if (!card || !pl) return null
      app.tree.zoom(card.group, 40)
      const { w, h } = pl.painter
      const s = startStroke(pl, { x: w / 2, y: h / 2 }, { mode: 'paint', size: 300, hardness: 0, opacity: 0.8, color: [1, 0.35, 0.2] })
      return s && ((u, v) => s.move({ x: u * w, y: v * h }))
    },
  }
}

/** Cards on screen, and how many of their pictures are drawn. */
function visibleStats(app: App) {
  const view = app.tree.canvas.bounds
  let visible = 0
  let ready = 0
  for (const c of cards.values()) {
    const b = c.media.worldBoxBounds
    if (b.x < view.width && b.y < view.height && b.x + b.width > 0 && b.y + b.height > 0) {
      visible++
      if (c.image.ready || !c.image.url) ready++
    }
  }
  return { visible, ready }
}

type Tool = 'select' | 'pen' | 'arrow' | 'text' | ShapeKind | 'brush' | 'erase' | 'clone'

const TOOLS: { id: Tool; label: string; key: string }[] = [
  { id: 'select', label: 'Select', key: 'v' },
  { id: 'pen', label: 'Mark: pen', key: 'p' },
  { id: 'arrow', label: 'Mark: arrow', key: 'a' },
  { id: 'text', label: 'Mark: text', key: 't' },
  { id: 'rect', label: 'Rect', key: 'r' },
  { id: 'ellipse', label: 'Ellipse', key: 'o' },
  { id: 'star', label: 'Star', key: 's' },
  { id: 'brush', label: 'Brush', key: 'b' },
  { id: 'erase', label: 'Eraser', key: 'e' },
  { id: 'clone', label: 'Clone', key: 'c' },
]

const hex = (c: [number, number, number]) => '#' + c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')
const rgb = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number]

function cardAt(app: App, x: number, y: number): Card | undefined {
  let hit: Card | undefined
  for (const c of cards.values()) {
    const b = c.media.worldBoxBounds
    if (x >= b.x && y >= b.y && x <= b.x + b.width && y <= b.y + b.height) hit = c // last drawn wins
  }
  void app
  return hit
}

function Spike() {
  const host = useRef<HTMLDivElement>(null)
  const [app, setApp] = useState<App | null>(null)
  const [tool, setToolState] = useState<Tool>('select')
  const toolRef = useRef<Tool>('select')
  const [brush, setBrush] = useState<BrushSettings>({ mode: 'paint', size: perfMode ? 300 : 40, hardness: perfMode ? 0 : 0.2, opacity: 0.8, color: [1, 0.35, 0.2] })
  const brushRef = useRef(brush)
  brushRef.current = brush
  const [selection, setSelection] = useState<IUI[]>([])
  const [, tick] = useReducer((n: number) => n + 1, 0)
  const [status, setStatus] = useState('Loading board…')
  const driver = useMemo(() => (app ? leaferDriver(app) : undefined), [app])

  const setTool = (t: Tool) => {
    toolRef.current = t
    setToolState(t)
    if (!app) return
    const drawing = t !== 'select'
    if (drawing) app.editor.cancel()
    app.tree.hitChildren = !drawing
    app.editor.hittable = !drawing
    app.cursor = drawing ? 'crosshair' : 'auto'
  }

  useEffect(() => {
    const a = new App({ view: host.current!, fill: '#0f1013', tree: { type: 'design', ...(perfMode ? { zoom: ZOOM } : {}) }, sky: {}, editor: {} })
    setApp(a)
    ;(window as unknown as { leaferApp: App }).leaferApp = a
    const t0 = performance.now()
    loadBoard(a).then(async (b) => {
      meter.milestone('board')
      if (SEED_MARKS) [...cards.values()].forEach((c, i) => i % 10 === 0 && c.stack.image && seedMarks(c))
      fitView(a)
      setStatus(`${b.stacks.length} cards, ${b.frames.length} frames loaded in ${Math.round(performance.now() - t0)} ms`)
      a.tree.once(RenderEvent.END, () => meter.milestone('rendered'))
      milestoneWhen('images', () => {
        const s = visibleStats(a)
        return s.visible > 0 && s.ready === s.visible
      })
      for (const c of [...cards.values()].filter((c) => c.stack.image).slice(0, PAINT_LAYERS)) await ensurePaintLayer(c)
    })
    // Level of detail after the view settles.
    let lodTimer: ReturnType<typeof setTimeout> | null = null
    a.tree.on(RenderEvent.END, () => {
      if (lodTimer) clearTimeout(lodTimer)
      lodTimer = setTimeout(() => updateLod(a), 150)
    })
    a.editor.on(EditorEvent.SELECT, () => {
      const list = [...a.editor.list]
      setSelection(list)
      const c = list.length === 1 ? cards.get(list[0].data?.cardId as string) : undefined
      if (c) loadVersions(c).then(tick)
    })
    a.tree.on(RenderEvent.END, tick)

    // Drawing tools: the tree stops taking hits, and the app-level pointer events draw.
    let stroke: Stroke | null = null
    let shape: ReturnType<typeof startShape> | null = null
    let paint: { move(p: { x: number; y: number }): void } | null = null
    a.on(PointerEvent.DOWN, async (e: PointerEvent) => {
      const t = toolRef.current
      if (t === 'select' || e.middle || Keyboard.isHoldSpaceKey()) return
      const page = e.getPagePoint()
      if (t === 'rect' || t === 'ellipse' || t === 'star') return void (shape = startShape(a, t, page))
      const card = cardAt(a, e.x, e.y)
      if (!card) return
      if (t === 'pen' || t === 'arrow') stroke = startMark(card, t, e.getInnerPoint(card.marks))
      else if (t === 'text') {
        const text = prompt('Mark text')
        if (text) addTextMark(card, e.getInnerPoint(card.marks), text)
      } else {
        const layer = await ensurePaintLayer(card)
        if (!layer) return setStatus('Paint needs a card with an image')
        const p = e.getInnerPoint(layer.element)
        if (t === 'clone' && e.altKey) {
          setCloneSource(layer, p)
          return setStatus(`Clone source set at ${Math.round(p.x)}, ${Math.round(p.y)} — now paint`)
        }
        const b = { ...brushRef.current, mode: t === 'brush' ? 'paint' : t === 'erase' ? 'erase' : 'clone' } as BrushSettings
        const s = startStroke(layer, p, b)
        if (!s) return setStatus('Clone: Alt+click to set the source first')
        paint = { move: (q) => s.move(q) }
        ;(paint as { layer?: unknown }).layer = layer
      }
    })
    a.on(PointerEvent.MOVE, (e: PointerEvent) => {
      if (shape) shape.update(e.getPagePoint())
      if (stroke) stroke.update(e.getInnerPoint(stroke.card.marks))
      if (paint) {
        const layer = (paint as { layer?: { element: IUI } }).layer!
        paint.move(e.getInnerPoint(layer.element))
      }
    })
    a.on(PointerEvent.UP, () => {
      stroke?.end()
      if (shape) a.editor.select(shape.path)
      stroke = shape = paint = null
    })
    return () => a.destroy()
  }, [])

  useEffect(() => {
    if (!app) return
    const id = app.on_(KeyEvent.DOWN, (e: KeyEvent) => {
      if (app.editor.innerEditing || (e.origin as KeyboardEvent)?.target instanceof HTMLInputElement) return
      const t = TOOLS.find((x) => x.key === e.key?.toLowerCase() && !e.ctrlKey)
      if (t) setTool(t.id)
    })
    return () => app.off_(id)
  })

  const card = selection.length === 1 ? cards.get(selection[0].data?.cardId as string) : undefined
  const vectors = selection.filter(isVector)
  const bool = (op: BoolOp) => {
    const r = app && booleanOp(app, selection, op)
    if (r) app!.editor.select(r)
  }

  return (
    <div className="flex h-full flex-col text-sm text-zinc-200">
      <div className="flex items-center gap-1 border-b border-zinc-800 bg-zinc-925 px-2 py-1.5">
        <span className="mr-2 font-semibold text-amber-300">Leafer spike</span>
        {TOOLS.map((t) => (
          <button key={t.id} className={tool === t.id ? 'chip bg-amber-400! text-zinc-950!' : 'chip'} onClick={() => setTool(t.id)} title={`Key: ${t.key.toUpperCase()}`}>
            {t.label}
          </button>
        ))}
        <span className="ml-auto text-xs text-zinc-500">{status}</span>
      </div>
      <div className="relative flex min-h-0 flex-1">
        <div ref={host} className="relative min-w-0 flex-1" />
        {app && card && tool === 'select' && <CardOverlay card={card} onChange={tick} />}
        {app && perfMode && (
          <PerfHud
            canvas="Leafer"
            n={cards.size}
            driver={driver!}
            stats={() => {
              const s = visibleStats(app)
              return `visible ${s.visible} · drawn ${s.ready}`
            }}
          />
        )}
        <aside className={perfMode ? 'hidden' : 'w-64 space-y-3 overflow-y-auto border-l border-zinc-800 bg-zinc-925 p-3 text-xs'}>
          {(tool === 'brush' || tool === 'erase' || tool === 'clone') && (
            <section className="space-y-2">
              <h3 className="font-semibold text-zinc-300">Brush</h3>
              <Slider label="Size" min={2} max={300} value={brush.size} onChange={(size) => setBrush({ ...brush, size })} />
              <Slider label="Hardness" min={0} max={1} step={0.01} value={brush.hardness} onChange={(hardness) => setBrush({ ...brush, hardness })} />
              <Slider label="Opacity" min={0.02} max={1} step={0.01} value={brush.opacity} onChange={(opacity) => setBrush({ ...brush, opacity })} />
              {tool === 'brush' && (
                <label className="flex items-center gap-2">
                  Color <input type="color" value={hex(brush.color)} onChange={(e) => setBrush({ ...brush, color: rgb(e.target.value) })} />
                </label>
              )}
              {tool === 'clone' && <p className="text-zinc-500">Alt+click on a card to set the source, then paint. The offset stays aligned.</p>}
            </section>
          )}
          <section className="space-y-2">
            <h3 className="font-semibold text-zinc-300">Vector</h3>
            <p className="text-zinc-500">Draw shapes with Rect / Ellipse / Star. Select two or more (Shift+click) for booleans. Double-click a shape to edit nodes: drag points and handles, double-click the outline to add a point, Alt+click a point for corner/smooth, Delete removes, Esc leaves.</p>
            <div className="grid grid-cols-2 gap-1">
              {(['unite', 'subtract', 'intersect', 'exclude'] as BoolOp[]).map((op) => (
                <button key={op} className="chip justify-center" disabled={vectors.length < 2} onClick={() => bool(op)}>
                  {op}
                </button>
              ))}
            </div>
          </section>
          <section className="space-y-1 text-zinc-500">
            <h3 className="font-semibold text-zinc-300">Board</h3>
            <p>Ctrl+wheel zooms, wheel scrolls, Space or middle-drag pans. Marks tools draw on a card and are kept per version (step versions in the card overlay).</p>
            <p>Selected: {selection.length ? selection.map((s) => s.data?.cardId ?? s.tag).join(', ') : 'nothing'}</p>
          </section>
        </aside>
      </div>
    </div>
  )
}

function Slider(p: { label: string; min: number; max: number; step?: number; value: number; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="flex justify-between">
        {p.label} <span className="text-zinc-500">{p.value}</span>
      </span>
      <input className="w-full" type="range" min={p.min} max={p.max} step={p.step ?? 1} value={p.value} onChange={(e) => p.onChange(Number(e.target.value))} />
    </label>
  )
}

/** React controls pinned over the selected card: they follow pan, zoom and drag (re-rendered on every Leafer render). */
function CardOverlay({ card, onChange }: { card: Card; onChange: () => void }) {
  const b = card.group.worldBoxBounds
  const layer = paintLayerOf(card)
  const n = card.versions.length
  const step = (d: number) => {
    saveMarks(card)
    showVersion(card, (card.index + d + n) % n)
    swapIn(card)
    onChange()
  }
  return (
    <div className="pointer-events-none absolute left-0 top-0" style={{ transform: `translate(${b.x}px, ${b.y - 34}px)`, width: Math.max(b.width, 220) }}>
      <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900/95 px-1.5 py-1 text-xs shadow-lg">
        {n > 1 && (
          <>
            <button className="btn-ghost py-0!" onClick={() => step(-1)}>‹</button>
            <span>
              v{card.index + 1}/{n}
            </span>
            <button className="btn-ghost py-0!" onClick={() => step(1)}>›</button>
          </>
        )}
        <button className="btn-ghost py-0!" onClick={() => (setBusy(card, !card.busy), onChange())}>{card.busy ? 'Stop' : 'Fake busy'}</button>
        <span className="text-zinc-500">{marksCount(card)} marks</span>
        {layer && (
          <select className="ml-auto bg-zinc-800" value={(layer.element.blendMode as string) ?? 'pass-through'} onChange={(e) => ((layer.element.blendMode = e.target.value as never), onChange())}>
            {['pass-through', 'normal', 'multiply', 'screen', 'overlay', 'color', 'luminosity'].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        )}
      </div>
    </div>
  )
}

// No StrictMode: its double mount would load the board into two Leafer apps.
createRoot(document.getElementById('root')!).render(<Spike />)
