/** The paint tool on the board (B) and its tools, on a card's paint layers. Pressing on a card's picture paints on
 *  its active layer (a first layer is made when it has none).
 *  - Image edit (docs/card-system.md §3.2, the image kind's open view: kinds/imageEdit.tsx): double-clicking an image
 *    card, picking Paint with one image card selected, or pressing on a card's picture with Paint on opens that card
 *    (usePaint.card): the strip has the paint tools and Crop, the left panel its layers. Done, Esc or another board tool
 *    leaves. A box not drawn yet opens with Crop alone.
 *  - Brush and eraser.
 *  - Clone and healing: Alt+click sets the source; the offset then stays for the strokes after it (aligned). Both
 *    sample the picture with the layers up to this one; healing also moves the copied detail to the colour around
 *    where it lands.
 *  - Smudge: drags what is under the brush along (its flow is the strength).
 *  - Fill: the area of similar colour around the click, judged on what the card shows.
 *  - Lasso and mask brush make the card's selection (Shift adds, Alt takes away), which limits all of the above. */
import { PointerEvent, type App, type IPointData } from 'leafer-editor'
import { fileUrl } from '../../lib/api'
import { withImageEffects } from '../../lib/imageProcess'
import { caps } from '../../lib/types'
import { cropTarget } from '../CropEditor'
import { fillPaint } from '../../kinds/empty'
import { studio, useStudio } from '../../studio/store'
import type { CardElement } from '../card'
import type { LeaferSync } from '../sync'
import { toolForKey, useTools, type Tools } from '../tools'
import { TOOLS } from '../Controls'
import { penPoint, StrokePath, type InputPoint } from './brush'
import { fillPixels, floodFill } from './fill'
import { PaintLayers, type CardPaint, type Layer, type View } from './layers'
import { Painter, type StrokeStyle } from './painter'
import type { SelectMode } from './selection'
import { brushFor, DAB_TOOLS, rgb, setBrushSize, swapColors, usePaint, type PaintTool } from './state'
import { PAINT_TOOLS, type PaintStripTool } from './paintTools'
import { download, fileName } from '../vector/exporter'
import { cardTitle } from '../../studio/boardView'
import { PaintUndo } from './undo'
import { loadBrushes } from './brushLibrary'

interface Stroke {
  kind: 'stroke'
  cp: CardPaint
  layer: Layer
  tool: PaintTool
  path: StrokePath
  /** Points that came before the layer and the GPU were ready. */
  queue: InputPoint[] | null
  /** The clone source relative to the pointer. */
  offset: IPointData | null
  /** Smudge: where the last dab was. */
  prev: IPointData | null
  started: Promise<void>
  failed: boolean
}

interface MaskStroke {
  kind: 'mask'
  cp: CardPaint
  path: StrokePath
  subtract: boolean
}

interface Lasso {
  kind: 'lasso'
  cp: CardPaint
  points: IPointData[]
  mode: SelectMode
}

type Gesture = Stroke | MaskStroke | Lasso

/** The part of a canvas at the layers' size that the card shows (its crop), as a PNG data URL. */
function cut(c: HTMLCanvasElement, v: View) {
  if (v.x === 0 && v.y === 0 && v.w === c.width && v.h === c.height) return c
  const out = document.createElement('canvas')
  out.width = v.w
  out.height = v.h
  out.getContext('2d')!.drawImage(c, -v.x, -v.y)
  return out
}

/** Image edit's export formats. */
export type PictureFormat = 'png' | 'jpg' | 'webp'

/** The mounted controller (the Inspector's layers panel uses it). */
export let paintController: PaintController | null = null

export class PaintController {
  readonly layers: PaintLayers
  readonly painter = new Painter()
  readonly undo: PaintUndo
  private g: Gesture | null = null
  /** A fill on its way (the next one waits). */
  private filling: Promise<void> = Promise.resolve()
  /** Clone source per card: where Alt+click set it, and the offset once a stroke used it. */
  private clone = new Map<string, { source: IPointData; offset: IPointData | null }>()
  private offs: (() => void)[] = []

  constructor(
    private app: App,
    private sync: LeaferSync,
    private tools: Tools,
  ) {
    this.layers = new PaintLayers(sync)
    this.undo = new PaintUndo(sync.history, this.layers, this.painter)
    this.layers.undo = this.undo
    this.offs.push(
      this.layers.listen((cp, why, layer) => {
        this.painter.invalidate(cp, layer)
        if (why !== 'layer') this.undo.forget(cp)
      }),
    )
    const ids = [app.on_(PointerEvent.DOWN, this.down, this), app.on_(PointerEvent.MOVE, this.move, this), app.on_(PointerEvent.UP, this.up, this)]
    this.offs.push(() => app.off_(ids))
    const board = studio.get().board
    if (board) this.layers.reconcile(board)
    this.offs.push(
      useStudio.subscribe((s, prev) => {
        if (!s.board || s.board === prev.board) return
        this.layers.reconcile(s.board)
        // The open card went away (deleted, or a vector now).
        const card = usePaint.getState().card
        if (card && !this.editable(card)) this.leave()
      }),
    )
    const tool = useTools.subscribe((s, prev) => {
      if (s.tool === prev.tool) return
      const card = usePaint.getState().card
      // Paint picked with one image card selected: Paint mode on it.
      if (s.tool === 'paint' && !card) {
        const sel = studio.get().selected
        // An empty card selected: painted into (it becomes an image card, kinds/empty.tsx).
        if (sel.length === 1 && studio.get().stacks[sel[0]]?.kind === 'empty') return void fillPaint(sel[0])
        if (sel.length === 1 && this.paintable(sel[0])) usePaint.setState({ card: sel[0], ...(usePaint.getState().tool === 'crop' ? { tool: this.lastTool } : {}) })
      }
      // Any tool but paint's own (the hand is one) leaves the mode.
      if (card && s.tool !== 'paint' && s.tool !== 'hand') usePaint.setState({ card: null })
      if (prev.tool === 'paint' && s.tool !== 'paint') void this.layers.flushAll()
    })
    this.offs.push(tool, () => usePaint.setState({ card: null }))
    paintController = this
    void loadBrushes()
  }

  dispose() {
    for (const off of this.offs) off()
    this.layers.dispose()
    this.painter.close()
    if (paintController === this) paintController = null
  }

  get busy() {
    return !!this.g
  }

  get on() {
    return useTools.getState().tool === 'paint'
  }

  /** Can this card be painted (a kind with paint layers, with a picture, not open as a vector)? */
  paintable(stack: string) {
    const card = this.sync.cards.get(stack)
    return !!card && !!card.stack.image && !!caps(card.stack.kind).paint && !card.docOpen
  }

  /** Can this card be open in Image edit: painted, or cropped (a box not drawn yet only crops). */
  editable(stack: string) {
    const card = this.sync.cards.get(stack)
    return !!card && !card.docOpen && (this.paintable(stack) || !!cropTarget(card.stack))
  }

  /** Image edit on a card, with the paint tool on; `tool` picks the strip's tool (else the last paint tool: Crop is
   *  never where it opens). A card that only crops opens on Crop. */
  enter(stack: string, tool?: PaintTool) {
    if (!this.editable(stack)) return
    let t = tool ?? (usePaint.getState().tool === 'crop' ? this.lastTool : usePaint.getState().tool)
    if (!this.paintable(stack)) t = 'crop'
    usePaint.setState({ card: stack, tool: t })
    if (useTools.getState().tool !== 'paint') this.tools.set('paint')
  }

  /** Out of Paint mode (Done, Esc): back to Select. Its layers are saved as they change. */
  leave() {
    usePaint.setState({ card: null })
    const t = useTools.getState().tool
    if (t === 'paint' || t === 'hand') this.tools.set('select')
  }

  /** The paint tool Crop goes back to when it ends. */
  private lastTool: PaintTool = 'brush'

  /** Crop applied (Done, Enter) or cancelled (Esc): back to the last paint tool; a card that only crops closes. */
  endCrop() {
    const card = usePaint.getState().card
    if (!card || !this.paintable(card)) return this.leave()
    usePaint.setState({ tool: this.lastTool })
  }

  /** A tool from Paint mode's strip. */
  pick(id: PaintStripTool) {
    if (id === 'hand') return this.tools.set('hand')
    const card = usePaint.getState().card
    // Only Crop for a card that cannot be painted (a box not drawn yet).
    if (id !== 'crop' && card && !this.paintable(card)) return
    if (id !== 'crop') this.lastTool = id
    usePaint.setState({ tool: id })
    if (useTools.getState().tool !== 'paint') this.tools.set('paint')
  }

  /** A card's paint layers (made, empty, when it has none). */
  cardPaint(stack: string): CardPaint | null {
    const card = this.sync.cards.get(stack)
    return card ? this.layers.of(card, true) : null
  }

  /** The card whose picture is under a page point, if it can be painted. */
  cardAt(page: IPointData): CardElement | null {
    const card = this.sync.cardAt(page.x, page.y)
    return card && card.stack.image && caps(card.stack.kind).paint && !card.docOpen ? card : null
  }

  /** Where the clone or healing brush copies from with the pointer at `world`, as a world point: the Alt+click point
   *  until a stroke sets the offset, then the pointer plus it (null: no source set on this card). */
  cloneSource(stack: string, world: IPointData): IPointData | null {
    const c = this.clone.get(stack)
    const cp = this.layers.cards.get(stack)
    if (!c || !cp) return null
    const at = this.pixel(cp, world)
    return cp.group.getWorldPoint(c.offset ? { x: at.x + c.offset.x, y: at.y + c.offset.y } : c.source)
  }

  /** Image pixel under a world point, on a card's paint group. */
  private pixel(cp: CardPaint, world: IPointData) {
    return cp.group.getInnerPoint(world)
  }

  /** A pointer point in the layer's pixels, with the pen's pressure and lean and when it was (`native`: the browser's
   *  event, for the lean and the time). */
  private input(cp: CardPaint, e: { x: number; y: number; pressure?: number; pointerType?: string }, native?: globalThis.PointerEvent): InputPoint {
    const p = this.pixel(cp, { x: e.x, y: e.y })
    return penPoint(p.x, p.y, e, native)
  }

  private down(e: PointerEvent) {
    if (!this.on || e.middle || e.right || usePaint.getState().tool === 'crop') return
    const page = e.getPagePoint()
    // A press on an empty card paints into it (it becomes an image card first).
    const hit = this.sync.anyCardAt(page.x, page.y)
    if (hit?.stack.kind === 'empty') return void fillPaint(hit.stack.id)
    const card = this.cardAt(page)
    const open = usePaint.getState().card
    // While a card is open a press off it does nothing (Esc or a double-click outside leaves Image edit).
    if (!card || (open && open !== card.stack.id)) return
    // With none open, pressing on a card's picture paints that card (and puts Paint mode on it).
    if (!open) usePaint.setState({ card: card.stack.id })
    const tool = usePaint.getState().tool
    const cp = this.layers.of(card, true)
    if (!cp) return
    const b = brushFor(tool)
    if (tool === 'lasso') {
      const mode: SelectMode = e.shiftKey ? 'add' : e.altKey ? 'subtract' : 'replace'
      this.g = { kind: 'lasso', cp, points: [this.pixel(cp, e)], mode }
      return
    }
    if (tool === 'mask') {
      const g: MaskStroke = { kind: 'mask', cp, path: new StrokePath({ ...b, shape: 'round', grain: null, count: 1, taperEnd: 0 }, 1), subtract: !!e.altKey }
      this.g = g
      cp.select().paint(g.path.to(this.input(cp, e, e.origin as globalThis.PointerEvent)), g.subtract)
      return
    }
    // Alt+click with the clone or healing brush: the source.
    if ((tool === 'clone' || tool === 'heal') && e.altKey) {
      this.clone.set(card.stack.id, { source: this.pixel(cp, e), offset: null })
      return
    }
    let layer = cp.activeLayer
    if (!layer) layer = this.layers.addLayer(cp)
    if (tool === 'fill') return void this.fill(cp, layer, this.pixel(cp, e))
    if (!(DAB_TOOLS as PaintTool[]).includes(tool)) return
    let offset: IPointData | null = null
    if (tool === 'clone' || tool === 'heal') {
      const c = this.clone.get(card.stack.id)
      if (!c) return studio.set({ error: 'Alt+click where to copy from first' })
      const p = this.pixel(cp, e)
      c.offset ??= { x: c.source.x - p.x, y: c.source.y - p.y }
      offset = c.offset
    }
    const kind = tool === 'clone' ? 'clone' : tool === 'heal' ? 'heal' : tool === 'smudge' ? 'smudge' : 'color'
    const style: StrokeStyle = { kind, erase: tool === 'eraser', color: rgb(b.color), brush: b }
    const g: Stroke = { kind: 'stroke', cp, layer, tool, path: new StrokePath(b, (Math.random() * 2 ** 31) | 0), queue: [], offset, prev: null, started: Promise.resolve(), failed: false }
    this.g = g
    this.layers.painting = true
    g.started = layer.ready
      .then(() => this.painter.begin(cp, layer, style))
      .then(
        () => {
          const q = g.queue ?? []
          g.queue = null
          this.paint(g, q)
        },
        (err) => {
          g.failed = true
          studio.set({ error: (err as Error).message })
        },
      )
    this.feed(g, [this.input(cp, e, e.origin as globalThis.PointerEvent)])
  }

  private feed(g: Stroke, pts: InputPoint[]) {
    if (g.failed) return
    if (g.queue) g.queue.push(...pts)
    else this.paint(g, pts)
  }

  private paint(g: Stroke, pts: InputPoint[], end = false) {
    const dabs = pts.flatMap((p) => g.path.to(p))
    if (end) dabs.push(...g.path.finish())
    if (g.offset) for (const d of dabs) d.offset = g.offset
    // Smudge takes from where the last dab was.
    if (g.tool === 'smudge')
      for (const d of dabs) {
        d.offset = g.prev ? { x: g.prev.x - d.x, y: g.prev.y - d.y } : { x: 0, y: 0 }
        g.prev = { x: d.x, y: d.y }
      }
    this.painter.dabs(dabs)
    // The end taper: the stroke again, its tail thinned, now that its length is known.
    const tapered = end ? g.path.tapered() : null
    if (tapered) this.painter.replay(tapered)
  }

  /** The pointer points since the last event (all of them, from the pen's coalesced events). */
  private points(cp: CardPaint, e: PointerEvent) {
    const origin = e.origin as globalThis.PointerEvent | undefined
    const list = origin?.getCoalescedEvents?.() ?? []
    return list.length
      ? list.map((c) => {
          const w = this.app.getWorldPointByClient({ clientX: c.clientX, clientY: c.clientY })
          return this.input(cp, { x: w.x, y: w.y, pressure: c.pressure, pointerType: c.pointerType }, c)
        })
      : [this.input(cp, e, origin)]
  }

  private move(e: PointerEvent) {
    const g = this.g
    if (!g) return
    if (g.kind === 'lasso') {
      g.points.push(this.pixel(g.cp, e))
      g.cp.select().preview(g.points, 1.5 / Math.max(1e-6, Math.abs(g.cp.group.worldTransform.scaleX)))
      return
    }
    const pts = this.points(g.cp, e)
    if (g.kind === 'mask') return g.cp.select().paint(pts.flatMap((p) => g.path.to(p)), g.subtract)
    this.feed(g, pts)
  }

  private up() {
    const g = this.g
    if (!g) return
    this.g = null
    if (g.kind === 'lasso') {
      const sel = g.cp.select()
      sel.preview(null)
      // A click without a drag clears the selection.
      if (g.points.length < 3 && g.mode === 'replace') sel.clear()
      else sel.lasso(g.points, g.mode)
      this.layers.publish()
      return
    }
    if (g.kind === 'mask') {
      const sel = g.cp.select()
      sel.paint(g.path.finish(), g.subtract)
      sel.changed()
      this.layers.publish()
      return
    }
    void g.started.then(() => {
      if (!g.failed) this.paint(g, [], true)
      const changed = this.painter.end()
      this.layers.painting = false
      if (!changed) return
      this.undo.pixels(g.cp, g.layer, changed)
      this.layers.touch(g.cp, g.layer)
    })
  }

  /** Fill the area around a pixel (or, with no pixel, the whole selection) with the brush colour at its opacity. */
  fill(cp: CardPaint, layer: Layer, at: IPointData | null) {
    const run = async () => {
      const b = brushFor('fill')
      const tolerance = usePaint.getState().tolerance
      await layer.ready
      this.layers.painting = true
      try {
        await this.painter.begin(cp, layer, { kind: 'color', erase: false, color: rgb(b.color), brush: { ...b, shape: 'round', grain: null }, sources: !!at })
        const sel = cp.selection && !cp.selection.empty ? cp.selection : null
        let mask: Uint8Array
        let rect = { x: 0, y: 0, w: cp.w, h: cp.h }
        if (at) {
          const px = this.painter.readSample()
          const found = px && floodFill(px, cp.w, cp.h, at.x, at.y, Math.round(tolerance * 255), cp.view)
          if (!found) return void this.painter.end()
          mask = found.mask
          rect = found.rect
        } else {
          if (!sel) return void this.painter.end()
          mask = new Uint8Array(cp.w * cp.h).fill(255)
        }
        const selPx = sel ? sel.mask.getContext('2d')!.getImageData(rect.x, rect.y, rect.w, rect.h).data : null
        this.painter.region(rect, fillPixels(mask, cp.w, rect, rgb(b.color), b.opacity, selPx))
        const changed = this.painter.end()
        if (!changed) return
        this.undo.pixels(cp, layer, changed)
        this.layers.touch(cp, layer)
      } catch (err) {
        this.painter.end()
        studio.set({ error: (err as Error).message })
      } finally {
        this.layers.painting = false
      }
    }
    this.filling = this.filling.then(run)
    return this.filling
  }

  /** The selection buttons: fill it, select all, invert, clear. */
  selectionAction(stack: string, action: 'fill' | 'all' | 'invert' | 'clear') {
    const cp = this.cardPaint(stack)
    if (!cp) return
    if (action === 'fill') {
      const layer = cp.activeLayer ?? this.layers.addLayer(cp)
      return void this.fill(cp, layer, null)
    }
    cp.select()[action]()
    this.layers.publish()
  }

  // -- AI (step 5) ------------------------------------------------------------------------------------------------

  /** The picture with its visible layers over it, as the board shows it (what Render paint with AI sends). */
  async paintOver(stack: string): Promise<string | null> {
    const cp = this.layers.cards.get(stack)
    return cp ? ((await this.composite(cp))?.toDataURL('image/png') ?? null) : null
  }

  /** Save the picture with its visible layers (as the board shows it, crop and all) as a file, at `scale`. JPG has no
   *  see-through, so it goes on white. */
  async exportPicture(stack: string, format: PictureFormat, scale = 1) {
    try {
      const cp = this.cardPaint(stack)
      const c = cp && (await this.composite(cp))
      if (!c) return
      // Browsers cap canvases at about 16k px a side.
      const k = Math.min(scale, 16384 / Math.max(c.width, c.height))
      const out = document.createElement('canvas')
      out.width = Math.max(1, Math.round(c.width * k))
      out.height = Math.max(1, Math.round(c.height * k))
      const ctx = out.getContext('2d')!
      if (format === 'jpg') {
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, out.width, out.height)
      }
      const s = useStudio.getState().stacks[stack]
      ctx.imageSmoothingQuality = 'high'
      withImageEffects(ctx, s?.effects, () => ctx.drawImage(c, 0, 0, out.width, out.height))
      const type = format === 'jpg' ? 'image/jpeg' : `image/${format}`
      const blob = await new Promise<Blob | null>((ok) => out.toBlob(ok, type, 0.92))
      if (!blob) throw new Error(`Could not make the ${format.toUpperCase()}`)
      download(blob, `${fileName(s ? cardTitle(s) : 'image')}${scale === 1 ? '' : `@${scale}x`}.${format}`)
    } catch (e) {
      studio.set({ error: `Could not export: ${(e as Error).message}` })
    }
  }

  /** The picture with its visible layers over it, cut to the card's crop. */
  private async composite(cp: CardPaint): Promise<HTMLCanvasElement | null> {
    const img = cp.card.stack.image
    if (!img) return null
    await Promise.all(cp.layers.map((l) => l.ready))
    // The uncropped picture (the layers are at its size); the crop is cut out at the end.
    const pic = await createImageBitmap(await (await fetch(fileUrl(img.crop?.file ?? img.file))).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
    const c = document.createElement('canvas')
    c.width = cp.w
    c.height = cp.h
    const ctx = c.getContext('2d')!
    ctx.drawImage(pic, 0, 0, c.width, c.height)
    pic.close()
    for (const l of cp.layers) {
      if (!l.visible || l.opacity <= 0) continue
      ctx.globalAlpha = l.opacity
      ctx.globalCompositeOperation = l.blend === 'normal' ? 'source-over' : l.blend
      ctx.drawImage(l.el.canvas!.view as HTMLCanvasElement, 0, 0)
    }
    return cut(c, cp.view)
  }

  /** Keys while the paint tool is on: [ and ] size; in Paint mode also the paint tools' letters and X (swap colours),
   *  while the board's tool letters do nothing. True when handled. */
  /** Esc in Image edit: drops a lasso being drawn, else clears the selection, else leaves (a stroke mid-way is let be). */
  private escape() {
    const g = this.g
    if (g?.kind === 'lasso') {
      this.g = null
      g.cp.select().preview(null)
      return
    }
    if (g) return
    const card = usePaint.getState().card
    const sel = card ? this.layers.cards.get(card)?.selection : null
    if (sel && !sel.empty) return void this.selectionAction(card!, 'clear')
    this.leave()
  }

  onKey(e: KeyboardEvent) {
    const mode = !!usePaint.getState().card
    if ((!this.on && !mode) || e.ctrlKey || e.metaKey) return false
    if (e.key === '[' || e.key === ']') {
      const k = e.key === ']' ? 1.2 : 1 / 1.2
      setBrushSize({ size: Math.max(1, Math.min(1000, Math.round(brushFor().size * k))) })
      return true
    }
    if (!mode) return false
    if (e.key === 'Escape') return this.escape(), true
    const t = toolForKey(e, PAINT_TOOLS)
    if (t) return this.pick(t.id), true
    if (e.code === 'KeyX' && !e.shiftKey && !e.altKey) return swapColors(), true
    return !!toolForKey(e, TOOLS)
  }
}
