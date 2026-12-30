/** Paint layers on the board (docs/leafer-migration.md, phase 3, step 1). The version a card shows can carry raster
 *  layers at the picture's full size: a cropped version's at the uncropped size, with the crop a window over them (so
 *  a crop never loses paint, and cropping does not reload the layers). Each is a Leafer Canvas element in a group over the picture (under the marks),
 *  with the layer's opacity, blend mode and visibility, so the board draws them like any other element. The server
 *  keeps them as PNG files (apps/server/src/paint.ts); a layer whose pixels changed is sent again 800 ms after the last
 *  stroke. Apply asks the server to flatten them into a new version. */
import { Box, Canvas, Group } from 'leafer-editor'
import { api, fileUrl } from '../../lib/api'
import { caps, type Board, type BoardImage, type BoardStack, type PaintBlend, type PaintLayers as SavedLayers } from '../../lib/types'
import { studio } from '../../studio/store'
import type { CardElement } from '../card'
import type { LeaferSync } from '../sync'
import { usePaint, type CardLayers } from './state'
import type { PaintUndo } from './undo'
import { Selection } from './selection'

export interface Layer {
  id: string
  name: string
  opacity: number
  blend: PaintBlend
  visible: boolean
  /** The board's copy of the pixels (straight alpha); the painter's GPU copy is put back into it as it paints. */
  el: Canvas
  /** The saved file ('' until first saved). */
  file: string
  /** Pixels changed since the last save. */
  dirty: boolean
  /** Resolves once the saved pixels are drawn in. */
  ready: Promise<void>
  loaded: boolean
}

export const newLayerId = () => `l${Math.random().toString(36).slice(2, 10)}`

/** A rectangle in layer pixels. */
export interface View {
  x: number
  y: number
  w: number
  h: number
}

/** The size of a version's layers: the uncropped picture's. */
export const layerSize = (img: BoardImage) => (img.crop ? { w: img.crop.w, h: img.crop.h } : { w: img.w, h: img.h })

/** The part of the layers the version shows (its crop). */
export const viewOf = (img: BoardImage): View => ({ x: img.crop?.at[0] ?? 0, y: img.crop?.at[1] ?? 0, w: img.w, h: img.h })

const sameView = (a: View, b: View) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

/** The paint layers of one card's shown version. */
export class CardPaint {
  /** The layers, in layer pixels. */
  readonly group = new Group({ hittable: false })
  /** Over the picture, its size: shows the group through the crop. */
  readonly frame = new Box({ name: 'paint', overflow: 'hide', hittable: false })
  view: View = { x: 0, y: 0, w: 0, h: 0 }
  layers: Layer[] = []
  active: string | null = null
  /** Stamp of the copy loaded or last saved. */
  stamp = 0
  /** Layer properties or order changed since the last save. */
  changed = false
  saving: Promise<void> | null = null
  /** The selection mask (made on first use). */
  selection: Selection | null = null
  /** Bumped by every change, so a save knows whether more came in while it was on its way. */
  rev = 0

  constructor(
    readonly card: CardElement,
    readonly stack: string,
    readonly image: string,
    readonly w: number,
    readonly h: number,
    view: View,
  ) {
    this.frame.add(this.group)
    this.setView(view)
  }

  /** Show this part of the layers (the crop changed). */
  setView(v: View) {
    this.view = v
    this.frame.set({ width: v.w, height: v.h })
    this.group.set({ x: -v.x, y: -v.y })
  }

  get dirty() {
    return this.changed || this.layers.some((l) => l.dirty)
  }

  layer(id: string | null) {
    return this.layers.find((l) => l.id === id) ?? null
  }

  get activeLayer() {
    return this.layer(this.active) ?? this.layers.at(-1) ?? null
  }

  ctx(l: Layer) {
    return l.el.context as unknown as CanvasRenderingContext2D
  }

  makeLayer(o: { id: string; name: string; opacity?: number; blend?: PaintBlend; visible?: boolean; file?: string }): Layer {
    const el = new Canvas({ width: this.w, height: this.h, pixelRatio: 1, hittable: false, smooth: true })
    const l: Layer = { id: o.id, name: o.name, opacity: o.opacity ?? 1, blend: o.blend ?? 'normal', visible: o.visible ?? true, el, file: o.file ?? '', dirty: false, ready: Promise.resolve(), loaded: true }
    this.style(l)
    if (l.file) {
      l.loaded = false
      l.ready = loadInto(this.ctx(l), l.file, this.w, this.h).then(
        () => {
          l.loaded = true
          el.paint()
        },
        (e) => {
          l.loaded = true
          studio.set({ error: `A paint layer did not load: ${(e as Error).message}` })
        },
      )
    }
    return l
  }

  /** The layer's element in line with its properties. */
  style(l: Layer) {
    l.el.set({ opacity: l.opacity, blendMode: l.blend === 'normal' ? 'pass-through' : l.blend, visible: l.visible })
  }

  /** The elements in the layers' order (bottom first). */
  arrange() {
    this.group.removeAll()
    for (const l of this.layers) this.group.add(l.el)
    if (this.selection) this.group.add([this.selection.el, this.selection.outline])
  }

  /** The selection, made empty on first use. */
  select(): Selection {
    if (!this.selection) {
      this.selection = new Selection(this.w, this.h, () => this.view)
      this.arrange()
    }
    return this.selection
  }

  dispose() {
    this.frame.remove()
    for (const l of this.layers) l.el.destroy()
    this.layers = []
    this.selection?.dispose()
    this.selection = null
  }
}

async function loadInto(ctx: CanvasRenderingContext2D, file: string, w: number, h: number) {
  const res = await fetch(fileUrl(file))
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
  ctx.clearRect(0, 0, w, h)
  ctx.drawImage(bmp, 0, 0)
  bmp.close()
}

const toDataUrl = (c: HTMLCanvasElement) =>
  new Promise<string>((resolve, reject) =>
    c.toBlob((b) => {
      if (!b) return reject(new Error('Could not encode the paint layer'))
      const r = new FileReader()
      r.onload = () => resolve(r.result as string)
      r.onerror = () => reject(r.error)
      r.readAsDataURL(b)
    }, 'image/png'),
  )

/** Every card's paint layers, kept in line with the board. */
export class PaintLayers {
  readonly cards = new Map<string, CardPaint>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private listeners = new Set<(cp: CardPaint, why: 'reload' | 'gone' | 'layer', layer?: Layer) => void>()
  /** A stroke is being painted (saves wait). */
  painting = false
  /** Records layer changes as undo steps (set by the controller). */
  undo: PaintUndo | null = null

  constructor(private sync: LeaferSync) {}

  /** The painter and undo hear when a card's layers are replaced or gone, or one layer is removed. */
  listen(fn: (cp: CardPaint, why: 'reload' | 'gone' | 'layer', layer?: Layer) => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  private emit(cp: CardPaint, why: 'reload' | 'gone' | 'layer', layer?: Layer) {
    for (const fn of this.listeners) fn(cp, why, layer)
  }

  private rec<T>(cp: CardPaint, run: () => T, merge?: string): T {
    return this.undo ? this.undo.structure(cp, run, merge) : run()
  }

  dispose() {
    for (const cp of this.cards.values()) {
      void this.save(cp)
      cp.dispose()
    }
    this.cards.clear()
    for (const t of this.timers.values()) clearTimeout(t)
  }

  /** Bring the layers in line with the board (after the sync has placed the cards). */
  reconcile(board: Board) {
    const seen = new Set<string>()
    for (const s of board.stacks) {
      const card = this.sync.cards.get(s.id)
      if (!card) continue
      seen.add(s.id)
      const cp = this.cards.get(s.id)
      const image = s.image?.id ?? ''
      // Same version (a crop only moves the window over its layers).
      const size = s.image && layerSize(s.image)
      if (cp && cp.card === card && cp.image === image && cp.w === size?.w && cp.h === size?.h) {
        const v = viewOf(s.image!)
        if (!sameView(v, cp.view)) {
          cp.setView(v)
          card.layout()
        }
        // Saved by another window: load it, unless there is work here still to send.
        const stamp = s.paint?.stamp ?? 0
        if (stamp > cp.stamp && !cp.dirty && !cp.saving && !this.painting) this.load(cp, s.paint ?? null)
        continue
      }
      if (cp) this.drop(cp)
      if (s.image && s.paint?.layers.length) this.attach(card, s, s.paint)
    }
    for (const [id, cp] of this.cards) if (!seen.has(id)) this.drop(cp)
    this.publish()
  }

  /** A card's layers, made (empty) when asked for and it has none. */
  of(card: CardElement, make = false): CardPaint | null {
    const s = card.stack
    const cp = this.cards.get(s.id)
    if (cp && cp.card === card && cp.image === s.image?.id) return cp
    if (!make || !s.image || !caps(s.kind).paint) return null
    return this.attach(card, s, null)
  }

  private attach(card: CardElement, s: BoardStack, saved: SavedLayers | null) {
    const img = s.image!
    const size = layerSize(img)
    const cp = new CardPaint(card, s.id, img.id, size.w, size.h, viewOf(img))
    card.clip.addAt(cp.frame, 0)
    card.paintGroup = cp.frame
    card.layout()
    this.cards.set(s.id, cp)
    if (saved) this.load(cp, saved)
    return cp
  }

  private load(cp: CardPaint, saved: SavedLayers | null) {
    const keep = cp.active
    for (const l of cp.layers) l.el.destroy()
    cp.layers = (saved?.layers ?? []).map((l) => cp.makeLayer(l))
    cp.active = cp.layer(keep) ? keep : (cp.layers.at(-1)?.id ?? null)
    cp.stamp = saved?.stamp ?? 0
    cp.changed = false
    cp.arrange()
    this.emit(cp, 'reload')
    this.publish()
  }

  /** The card's layers go (another version is shown, or the card is gone); unsaved work is sent first. */
  private drop(cp: CardPaint) {
    this.cards.delete(cp.stack)
    if (cp.card.paintGroup === cp.frame) cp.card.paintGroup = null
    this.emit(cp, 'gone')
    const t = this.timers.get(cp.stack)
    if (t) clearTimeout(t)
    this.timers.delete(cp.stack)
    if (cp.dirty) void this.send(cp).finally(() => cp.dispose())
    else if (cp.saving) void cp.saving.finally(() => cp.dispose())
    else cp.dispose()
  }

  /** The panel's view of the layers. */
  publish() {
    const cards: Record<string, CardLayers> = {}
    for (const [id, cp] of this.cards) {
      cards[id] = {
        image: cp.image,
        active: cp.activeLayer?.id ?? null,
        saving: !!cp.saving || cp.dirty,
        selection: !!cp.selection && !cp.selection.empty,
        layers: cp.layers.map((l) => ({ id: l.id, name: l.name, opacity: l.opacity, blend: l.blend, visible: l.visible })),
      }
    }
    usePaint.setState({ cards })
  }

  // -- changes -----------------------------------------------------------------------------------------------------

  /** Something about the card's layers changed: publish it and save soon. */
  touch(cp: CardPaint, pixels?: Layer) {
    if (pixels) pixels.dirty = true
    else cp.changed = true
    cp.rev++
    this.publish()
    this.schedule(cp)
  }

  addLayer(cp: CardPaint, at = cp.layers.length, o: { id?: string; name?: string } = {}) {
    return this.rec(cp, () => this.add(cp, at, o))
  }

  private add(cp: CardPaint, at: number, o: { id?: string; name?: string }) {
    const n = cp.layers.length + 1
    let name = o.name ?? `Layer ${n}`
    for (let i = n; cp.layers.some((l) => l.name === name); i++) name = `Layer ${i + 1}`
    const l = cp.makeLayer({ id: o.id ?? newLayerId(), name })
    l.dirty = true
    cp.layers.splice(at, 0, l)
    cp.active = l.id
    cp.arrange()
    this.touch(cp)
    return l
  }

  removeLayer(cp: CardPaint, id: string) {
    const i = cp.layers.findIndex((l) => l.id === id)
    if (i < 0) return
    return this.rec(cp, () => {
      const [l] = cp.layers.splice(i, 1)
      l.el.remove()
      if (cp.active === id) cp.active = (cp.layers[Math.min(i, cp.layers.length - 1)] ?? null)?.id ?? null
      cp.arrange()
      this.emit(cp, 'layer', l)
      this.touch(cp)
      return l
    })
  }

  setLayer(cp: CardPaint, id: string, o: Partial<Pick<Layer, 'name' | 'opacity' | 'blend' | 'visible'>>) {
    const l = cp.layer(id)
    if (!l) return
    // A dragged opacity slider is one step.
    this.rec(
      cp,
      () => {
        Object.assign(l, o)
        cp.style(l)
        this.touch(cp)
      },
      'opacity' in o ? `opacity:${id}` : undefined,
    )
  }

  /** Move a layer to index `to` (bottom first). */
  moveLayer(cp: CardPaint, id: string, to: number) {
    const i = cp.layers.findIndex((l) => l.id === id)
    if (i < 0) return
    this.rec(cp, () => {
      const [l] = cp.layers.splice(i, 1)
      cp.layers.splice(Math.max(0, Math.min(cp.layers.length, to)), 0, l)
      cp.arrange()
      this.touch(cp)
    })
  }

  setActive(cp: CardPaint, id: string) {
    cp.active = id
    this.publish()
  }

  // -- saving ------------------------------------------------------------------------------------------------------

  private schedule(cp: CardPaint, ms = 800) {
    const t = this.timers.get(cp.stack)
    if (t) clearTimeout(t)
    this.timers.set(
      cp.stack,
      setTimeout(() => {
        this.timers.delete(cp.stack)
        if (this.painting) return this.schedule(cp, 400)
        void this.save(cp)
      }, ms),
    )
  }

  /** Send the card's unsaved changes now (and wait for any save on its way). */
  async save(cp: CardPaint) {
    while (cp.saving) await cp.saving
    if (!cp.dirty) return
    await this.send(cp)
  }

  /** Every card's unsaved changes, now. */
  async flushAll() {
    await Promise.all([...this.cards.values()].map((cp) => this.save(cp)))
  }

  private send(cp: CardPaint): Promise<void> {
    const run = async () => {
      const rev = cp.rev
      const dirty = cp.layers.filter((l) => l.dirty || !l.file)
      for (const l of dirty) l.dirty = false
      cp.changed = false
      try {
        await Promise.all(cp.layers.map((l) => l.ready))
        const pngs = new Map(await Promise.all(dirty.map(async (l) => [l.id, await toDataUrl(l.el.canvas!.view as HTMLCanvasElement)] as const)))
        const r = await api.savePaint({
          stack: cp.stack,
          image: cp.image,
          layers: cp.layers.map((l) => ({ id: l.id, name: l.name, opacity: l.opacity, blend: l.blend, visible: l.visible, png: pngs.get(l.id) })),
        })
        const saved = new Map((r.paint?.layers ?? []).map((l) => [l.id, l]))
        for (const l of cp.layers) l.file = saved.get(l.id)?.file ?? l.file
        cp.stamp = Math.max(cp.stamp, r.paint?.stamp ?? 0)
      } catch (e) {
        // Try again later; the pixels are still here.
        for (const l of dirty) l.dirty = true
        cp.changed = true
        studio.set({ error: `Paint layers not saved: ${(e as Error).message}` })
        if (this.cards.get(cp.stack) === cp) this.schedule(cp, 5000)
        return
      }
      if (cp.rev !== rev && this.cards.get(cp.stack) === cp) this.schedule(cp, 200)
    }
    const p = run().finally(() => {
      if (cp.saving === p) cp.saving = null
      this.publish()
    })
    cp.saving = p
    this.publish()
    return p
  }

  /** Apply: the layers flattened over the picture as a new version (made on the server, from the saved files). */
  async apply(stack: string) {
    const cp = this.cards.get(stack)
    if (!cp) return
    await this.save(cp)
    if (cp.dirty) throw new Error('The paint layers could not be saved')
    await api.applyPaint(cp.stack, cp.image)
  }
}
