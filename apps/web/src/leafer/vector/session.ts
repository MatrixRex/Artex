/** Vector cards on the board (docs/leafer-migration.md, phase 2 steps 1–4).
 *
 *  Double-click a vector card to open it: its document is drawn live in the card, only its paths can be selected, and
 *  Esc (with Select on) or a double-click outside the card closes it and saves a new version if anything changed; the
 *  rest of the board is faded meanwhile and a click on it does nothing. Inside, double-click a
 *  path (or select it and press Enter) to edit its points (pathEditor.ts).
 *  Pen (P), Pencil (Shift+P) and the shapes draw into a vector card (docs/ui-redesign.md §5): in an open card they add
 *  to it; with no card open, a press on a closed vector card opens it and draws into it, and a press anywhere else (the
 *  empty board, an image card) starts a new card there ("Vector N"), open, with the tool still on. The new card is
 *  only on this screen until Done: then it is fitted to what was drawn and saved with that as its first version (with
 *  nothing drawn it goes away). They draw in the vector tools' own fill and stroke (nextStyle.ts, set in the
 *  context bar), remembered per tool family. New items are named by kind ("Rectangle 3", structure.layerNames).
 *  Shapes (R, O, L, Shift+L for an arrow, and polygon and star from the Shape slot): drag (Shift keeps the proportions,
 *  Alt draws from the centre; a click makes a 100 × 100 one). They stay live shapes (shapes.ts) until their points are
 *  edited.
 *  Booleans (Ctrl+Alt+U / S / I / X, or the panel): selected items become a live boolean group (booleans.ts);
 *  double-click it to pick its operands, Ctrl+E flattens, Ctrl+Shift+G ungroups.
 *  Region tools (regionTools.ts): shape builder (Shift+S), cut (X) and path eraser (E). The paint bucket (K) is in the
 *  point editor: it fills a path's own areas (areas.ts).
 *  Structure (structure.ts): Ctrl+G groups, Ctrl+Shift+G ungroups, Ctrl+Alt+M uses the bottom item as a mask; the
 *  panel aligns and distributes, the layers list orders, names, hides and locks. Items can be turned (a single item
 *  about its own rotation origin, which can be dragged), and moving, drawing and point editing snap (snapping.ts).
 *  Outline stroke (Ctrl+Alt+O, outline.ts), text on a path and repeats (textPath.ts, repeat.ts; live, kept current by
 *  live.ts with the boolean groups).
 *  Import and export (svgImport.ts, exporter.ts): an .svg file dropped on an open card (or picked from its toolbar) is
 *  added to it; dropped on the board (or picked from the board's menu) it becomes a new vector card. A card exports
 *  as SVG, PNG at a scale or PDF from its toolbar or its right-click menu.
 *  Variable width strokes (widths.ts): the width tool (Shift+W) adds and drags width points; the Stroke row picks and
 *  saves width profiles.
 *  Ctrl+C / Ctrl+X / Ctrl+V copy, cut and paste items inside open cards (pasted into the card they were copied from:
 *  moved a little), Ctrl+D duplicates them (moved a little). A new vector card is one undo step: undoing it closes
 *  it and takes it off the board (as Delete does), redo brings it back. */
import { Group, Line, PointerEvent, RenderEvent, UI, type App, type IPointData, type IUI, type Path } from 'leafer-editor'
import { studio, useStudio } from '../../studio/store'
import { kindSpec, type BoardStack } from '../../lib/types'
import { api, fileUrl } from '../../lib/api'
import { CardElement, STRIP } from '../card'
import type { LeaferSync } from '../sync'
import { useTools, type Tool, type Tools } from '../tools'
import { flattenGroup, flattenItems, flattenRepeat, isBoolGroup, itemsOutline, makeBoolean, resultOf, setOp, ungroup } from './booleans'
import { refreshDoc } from './live'
import { outlineItems } from './outline'
import { expandRepeat, isRepeat, makeRepeat, makeRepeatAlong, sourceOf, type RepeatSpec } from './repeat'
import { saveBrush, type Brush } from './brushes'
import { outlineText } from './textOutline'
import { kindOf } from './paint'
import { familyOf, nextStyle } from './nextStyle'
import { detach, guideOf, isTextPath, makeTextPath } from './textPath'
import { docSize, isolate, isVectorItem, isVectorPath, loadDoc, newDoc, prepareDoc, saveDoc, shapePath, toSVG, vectorPath } from './doc'
import { exportFile, fileName, savedSource, vectorSource, type ExportKind, type Source } from './exporter'
import { importSVG, skippedNote } from './svgImport'
import * as G from './geometry'
import type { BoolOp } from './geometry'
import type { History } from '../history'
import { PathEditor, useEdit } from './pathEditor'
import { refit, setShape } from './shapes'
import { RegionTools } from './regionTools'
import { WidthTool } from './widths'
import { hasMarkClipboardSince } from '../actions'
import { CARD_ONLY_TOOLS, bumpVector, isRegionTool, isShapeTool, useVector, type ShapeTool } from './state'
import { clearGuides, fromDoc, guideBoxes, pointsIn, snapMove, snapPoint, toDoc } from './snapping'
import { align, distribute, docItems, isGroupItem, itemBox, kindName, layerChildren, layerNames, makeGroup, moveBy, moveLayer, newName, ungroupPlain, union, useAsMask, setMaskType, type Align, type MaskType } from './structure'

export { useVector }

/** What the panel changes on a path. */
const STYLE_KEYS = ['fill', 'stroke', 'strokeWidth', 'strokeAlign', 'strokeCap', 'strokeJoin', 'dashPattern', 'dashOffset', 'startArrow', 'endArrow', 'shadow', 'innerShadow', 'filter'] as const

/** Items copied in an open card (Ctrl+C): their JSON, the card they came from and when. */
let clipboard: { json: object[]; stack: string; at: number; cut: boolean } | null = null

/** How far (doc units) a paste into the same card and a duplicate move their copies. */
const NUDGE = 10

/** Room left round a new card's first path. */
const PAD = 24

/** Unsaved edits of an open card are kept in this browser until it closes (a reload or crash does not lose them). */
const backupKey = (stack: string) => `studio.vector.backup.${stack}`
function readBackup(stack: string, image: string): object | null {
  try {
    const b = JSON.parse(localStorage.getItem(backupKey(stack)) ?? 'null')
    return b && b.image === image && b.doc ? b.doc : null
  } catch {
    return null
  }
}
function writeBackup(stack: string, image: string, doc: object | null) {
  try {
    if (doc) localStorage.setItem(backupKey(stack), JSON.stringify({ image, doc }))
    else localStorage.removeItem(backupKey(stack))
  } catch {
    /* storage unavailable */
  }
}

/** What a doc holds, to tell whether it changed: not where it sits in its card (that follows the card's size). */
function docState(doc: Group) {
  const { x: _x, y: _y, scaleX: _sx, scaleY: _sy, ...rest } = doc.toJSON() as Record<string, unknown>
  return JSON.stringify(rest)
}

/** A document from a saved SVG (the importer's artboard: the SVG's size). */
async function docFromSVG(file: string) {
  const res = await fetch(fileUrl(file))
  if (!res.ok) throw new Error(`Could not load the SVG (${res.status})`)
  const r = await importSVG(await res.text())
  const note = skippedNote(r.skipped)
  if (note) studio.set({ error: note })
  const doc = newDoc(Math.max(1, Math.round(r.w)), Math.max(1, Math.round(r.h)), r.items)
  prepareDoc(doc)
  return doc
}

export class VectorController {
  readonly editor: PathEditor
  readonly regions: RegionTools
  readonly widths: WidthTool
  card: CardElement | null = null
  doc: Group | null = null
  private startJson = ''
  private prevBeforeSelect: unknown
  private prevEditor: Record<string, unknown> = {}
  /** The open card when it is new: on this screen only until it is saved on Done (startCard). */
  private fresh: CardElement | null = null
  /** The pointer is down (a press on a closed card draws once the card has opened, if it is still down). */
  private pressed = false
  private pencil: { line: Line; pts: IPointData[]; px: number } | null = null
  /** A shape being dragged out. */
  private shaping: { path: Path; tool: ShapeTool; start: IPointData; moved: boolean; pts: G.Pt[] } | null = null
  private offs: (() => void)[] = []
  private entering = false
  private backupTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    private app: App,
    private sync: LeaferSync,
    readonly tools: Tools,
  ) {
    this.editor = new PathEditor(app, sync.history)
    this.regions = new RegionTools({ app, history: sync.history, doc: () => this.doc, changed: () => this.changed() })
    this.widths = new WidthTool({ history: sync.history, doc: () => this.doc, changed: () => this.changed() })
    const ids = [app.on_(PointerEvent.DOWN, this.down, this), app.on_(PointerEvent.MOVE, this.move, this), app.on_(PointerEvent.UP, this.up, this)]
    this.offs.push(() => app.off_(ids))
    this.offs.push(useTools.subscribe((s, prev) => s.tool !== prev.tool && this.onTool(s.tool)))
    // Shapes resized with the board's handles take the new size into their parameters; boolean groups follow their
    // operands (also after undo, a delete or a nudge: checked after every frame, cheaply).
    const eids = app.editor.on_(['editor.scale'], () => this.refitSelection())
    const sids = app.editor.on_('editor.select', () => bumpVector())
    const rids = app.tree.on_(RenderEvent.END, () => this.doc && refreshDoc(this.doc))
    this.offs.push(() => app.editor.off_([eids, sids]), () => app.tree.off_(rids))
    this.offs.push(sync.history.listen(() => this.changed()))
    // Export from the card actions takes the open card's live document.
    vectorSource.live = (stack) => (this.card && this.card.stack.id === stack ? this.exportSource(this.card) : null)
    this.offs.push(() => (vectorSource.live = null))
    this.offs.push(sync.history.onStep(() => this.nameNew()))
  }

  /** Something in the open doc changed: results and the panel catch up. */
  changed() {
    if (this.doc) {
      refreshDoc(this.doc)
      isolate(this.doc)
    }
    bumpVector()
  }

  /** Items in the open doc when it was opened, or named since: the others are new and get a name of their kind
   *  ("Rectangle 3"); the ones it had keep showing a worked-out name (structure.layerNames), so opening a card changes
   *  nothing in it. */
  private known = new WeakSet<IUI>()

  private nameNew() {
    const doc = this.doc
    if (!doc) return
    for (const u of docItems(doc)) {
      if (this.known.has(u)) continue
      this.known.add(u)
      if (u.name || !kindName(u)) continue
      const name = newName(u, doc, layerNames(doc))
      if (name) u.name = name
    }
  }

  private refitSelection() {
    if (!this.doc) return
    const each = (u: IUI) => {
      if (isVectorPath(u)) refit(u)
      else if (isGroupItem(u)) u.children.forEach(each)
    }
    this.app.editor.list.forEach(each)
    refreshDoc(this.doc)
  }

  /** Inside the open doc (at any depth). */
  inDoc(el: IUI | null | undefined) {
    if (!this.doc || !el) return false
    for (let u: IUI | null | undefined = el.parent; u; u = u.parent) if (u === this.doc) return true
    return false
  }

  /** What a click on `u` selects in the open doc: `u` itself if its parent is the doc or an opened group, else the
   *  closed group round it (null: not in the doc). */
  pickable(u: IUI): IUI | null {
    if (!this.inDoc(u)) return null
    let pick: IUI = u
    for (let k: IUI = u; k.parent && k.parent !== this.doc; k = k.parent) if (!(isGroupItem(k.parent) && k.parent.hitChildren)) pick = k.parent
    // Locked items (or in a locked group) can't be selected until they are unlocked.
    for (let k: IUI | null | undefined = u; k && k !== this.doc; k = k.parent) if (k.locked) return null
    // A repeat's copies and a text's glyphs are drawn, not edited: they pick the repeat or text (its source or path
    // once it is open).
    for (let k: IUI | null | undefined = u; k && k !== this.doc; k = k.parent) {
      if (!k.data?.repCopies && !k.data?.tpGlyphs) continue
      const owner = k.parent as Group
      const inside = pick === owner || pick === k || this.within(pick, k)
      if (!inside) break
      if (!owner.hitChildren) return owner
      return (isRepeat(owner) ? sourceOf(owner) : guideOf(owner)) ?? owner
    }
    return pick.data?.boolResult ? (pick.parent ?? null) : pick
  }

  /** `u` is inside `group` (at any depth). */
  private within(u: IUI, group: IUI) {
    for (let k: IUI | null | undefined = u.parent; k; k = k.parent) if (k === group) return true
    return false
  }

  dispose() {
    for (const off of this.offs) off()
    this.editor.close()
  }

  /** Points being edited, a pen path or a pencil stroke in progress. */
  get busy() {
    return !!this.editor.drag || !!this.pencil || !!this.editor.drawing || !!this.shaping || this.regions.busy || this.widths.busy
  }

  // -- opening and closing a card ---------------------------------------------------------------------------------------

  /** Can this card be opened here: a vector card with a document or an SVG, or the one open now. */
  opens(card: CardElement) {
    return this.card === card || (vectorKind(card.stack) && !!(card.stack.image?.doc || card.stack.image?.svg))
  }

  async enter(card: CardElement) {
    if (this.card === card || this.entering) return
    const doc = card.stack.image?.doc
    const svg = card.stack.image?.svg
    if (!vectorKind(card.stack) || (!doc && !svg)) return
    await this.leave()
    this.entering = true
    try {
      // A version made on the server (vectorized or generated) has only its SVG: the document is built from it here.
      const loaded = doc ? await loadDoc(doc) : await docFromSVG(svg!)
      const image = card.stack.image!.id
      const backup = readBackup(card.stack.id, image)
      this.attach(card, loaded, image)
      // Edits left unsaved last time come back (and count as changes).
      if (backup) {
        const restored = UI.one(backup as never) as Group
        loaded.clear()
        loaded.data = restored.data
        loaded.add([...restored.children])
        prepareDoc(loaded)
        this.known = new WeakSet(docItems(loaded))
      }
    } catch (e) {
      studio.set({ error: (e as Error).message })
    } finally {
      this.entering = false
    }
  }

  private attach(card: CardElement, doc: Group, image: string) {
    this.card = card
    this.doc = doc
    this.known = new WeakSet(docItems(doc))
    this.startJson = docState(doc)
    let last = this.startJson
    // A new card has nothing on the server to restore to: no backup.
    if (image) this.backupTimer = setInterval(() => {
      if (this.doc !== doc) return
      const now = docState(doc)
      if (now === last) return
      last = now
      writeBackup(card.stack.id, image, now === this.startJson ? null : JSON.parse(now))
    }, 1500)
    card.clip.addAt(doc, 0)
    this.layoutDoc()
    card.docOpen = true
    card.clip.overflow = 'show'
    card.hitSelf = false
    card.forceRender()
    const ed = this.app.editor
    this.prevBeforeSelect = ed.config.beforeSelect
    // Only this card's items can be selected while it is open: a click inside a closed boolean group picks the group.
    ed.config.beforeSelect = ({ target }: { target: IUI | IUI[] | null }) => {
      const list = !target ? [] : Array.isArray(target) ? target : [target]
      return [...new Set(list.map((u) => this.pickable(u)).filter((u): u is IUI => !!u))]
    }
    // Inside a card items can be turned (about their rotation origin), and moves snap.
    this.prevEditor = { rotateable: ed.config.rotateable, beforeMove: ed.config.beforeMove }
    ed.config.rotateable = true
    ed.config.beforeMove = ((e: { target: IUI; x: number; y: number }) => this.snapMove(e)) as never
    ed.cancel()
    useVector.setState({ open: card.stack.id, label: card.stack.label, close: () => void this.leave() })
  }

  /** A move of the selection by the board's editor, snapped (snapping.ts). The move is in the target's parent's units. */
  private snapMove({ target, x, y }: { target: IUI; x: number; y: number }) {
    const doc = this.doc
    const sel = this.selection
    if (!doc || !sel.length) return true
    const boxes = sel.map((u) => itemBox(u, doc)).filter((b): b is G.Rect => !!b)
    if (!boxes.length) return true
    // Local move → world → doc, and back.
    const ex = target.getWorldPointByLocal({ x: 1, y: 0 }, undefined, true)
    const ey = target.getWorldPointByLocal({ x: 0, y: 1 }, undefined, true)
    const w = { x: ex.x * x + ey.x * y, y: ex.y * x + ey.y * y }
    const ow = doc.getWorldPoint({ x: 0, y: 0 })
    const o = doc.getInnerPoint(ow)
    const dw = doc.getInnerPoint({ x: ow.x + w.x, y: ow.y + w.y })
    const { w: aw, h: ah } = docSize(doc)
    const d = snapMove(doc, union(boxes), { x: dw.x - o.x, y: dw.y - o.y }, guideBoxes(doc, sel, { x: 0, y: 0, width: aw, height: ah }))
    const back = doc.getWorldPoint(d)
    const wx = back.x - ow.x
    const wy = back.y - ow.y
    const det = ex.x * ey.y - ey.x * ex.y
    if (!det) return true
    return { x: (wx * ey.y - ey.x * wy) / det, y: (ex.x * wy - wx * ex.y) / det }
  }

  /** Fit the artboard into the card's picture area (as the picture is drawn: contained, centred). */
  private layoutDoc() {
    const card = this.card!
    const { w, h } = docSize(this.doc!)
    const cw = card.width ?? 0
    const ih = Math.max(1, card.height ?? 0)
    const k = Math.min(cw / w, ih / h)
    this.doc!.set({ x: (cw - w * k) / 2, y: (ih - h * k) / 2, scaleX: k, scaleY: k })
  }

  /** Close the open card; a changed document is saved as a new version first. */
  async leave() {
    const card = this.card
    const doc = this.doc
    if (!card || !doc) return
    if (this.backupTimer) clearInterval(this.backupTimer)
    this.backupTimer = null
    const baseImage = card.stack.image?.id ?? ''
    this.editor.close()
    this.shaping?.path.remove()
    this.shaping = null
    this.regions.pick(null)
    this.widths.reset()
    refreshDoc(doc)
    this.card = null
    this.doc = null
    const ed = this.app.editor
    ed.config.beforeSelect = this.prevBeforeSelect as never
    Object.assign(ed.config, this.prevEditor)
    clearGuides()
    ed.cancel()
    if ((CARD_ONLY_TOOLS as readonly string[]).includes(useTools.getState().tool)) this.tools.set('select')
    card.hitSelf = true
    useVector.setState({ open: null, label: '', close: null })
    const inDoc = (el: IUI) => {
      for (let u: IUI | null | undefined = el; u; u = u.parent) if (u === doc) return true
      return false
    }
    const changed = docState(doc) !== this.startJson
    const done = () => {
      doc.remove()
      card.docOpen = false
      card.clip.overflow = 'hide'
      card.forceRender()
    }
    this.sync.history.forget(inDoc)
    if (this.fresh === card) {
      this.fresh = null
      return this.saveFresh(card, doc)
    }
    if (!changed) {
      writeBackup(card.stack.id, baseImage, null)
      return done()
    }
    // Kept until the save is through.
    writeBackup(card.stack.id, baseImage, doc.toJSON())
    doc.hittable = false
    this.growArtboard(card, doc)
    useVector.setState({ saving: true })
    try {
      const { image } = await saveDoc(doc, { stack: card.stack.id })
      writeBackup(card.stack.id, baseImage, null)
      // Keep the live document until the card shows the new picture (no flash of the old one).
      await this.cardShows(card.stack.id, image)
    } catch (e) {
      studio.set({ error: `Could not save the vector card: ${(e as Error).message}` })
    } finally {
      useVector.setState({ saving: false })
      done()
    }
  }

  /** Paths outside the artboard make it grow (never shrink); the card grows with it and its content stays put. */
  private growArtboard(card: CardElement, doc: Group) {
    const { w, h } = docSize(doc)
    let x0 = 0, y0 = 0, x1 = w, y1 = h
    for (const c of doc.children) {
      if (!isVectorItem(c)) continue
      // A boolean group's invisible operands don't count; its result does.
      const b = (isBoolGroup(c) ? (c.children.find((k) => k.data?.boolResult) ?? c) : c).getBounds('render', doc)
      if (!Number.isFinite(b.x) || (!b.width && !b.height)) continue
      x0 = Math.min(x0, Math.floor(b.x))
      y0 = Math.min(y0, Math.floor(b.y))
      x1 = Math.max(x1, Math.ceil(b.x + b.width))
      y1 = Math.max(y1, Math.ceil(b.y + b.height))
    }
    if (x0 === 0 && y0 === 0 && x1 === w && y1 === h) return
    for (const c of doc.children) c.set({ x: (c.x ?? 0) - x0, y: (c.y ?? 0) - y0 })
    doc.data = { ...doc.data, w: x1 - x0, h: y1 - y0 }
    const k = doc.scaleX ?? 1
    card.set({ x: (card.x ?? 0) + (doc.x ?? 0) + x0 * k, y: (card.y ?? 0) + (doc.y ?? 0) + y0 * k, width: (x1 - x0) * k, height: (y1 - y0) * k })
    card.layout()
    this.sync.touch(card)
  }

  /** A new vector card, open, centred on a page point: about 320 px on screen, one doc unit per page unit. It is only
   *  here until it is saved (saveFresh). */
  private startCard(at: IPointData) {
    const size = Math.max(64, Math.round(320 / (this.app.tree.zoomLayer.scaleX || 1)))
    const x = Math.round(at.x - size / 2)
    const y = Math.round(at.y - size / 2)
    const stack: BoardStack = {
      id: `new-vector-${Date.now()}`, kind: 'vector', label: nextVectorName(), description: '', x, y, w: size, h: size + STRIP,
      frame: null, busy: false, error: '', status: '', origin: '', image: null, versions: 0, versionIds: [], created: Date.now(),
      final: false, tags: [], rating: 0, props: {}, model_status: '', views: [], viewsBusy: [], viewsError: '', marks: null,
    }
    const card = CardElement.make(stack, x, y)
    this.app.tree.add(card)
    this.fresh = card
    this.attach(card, newDoc(size, size), '')
  }

  /** Done on a new card: fitted to what was drawn (with a margin) and saved as a card whose first version it is; with
   *  nothing drawn it goes away. Making it is one undo step, as for any new vector card. */
  private async saveFresh(card: CardElement, doc: Group) {
    const remove = () => {
      doc.remove()
      card.remove()
    }
    let box: G.Rect | null = null
    for (const c of doc.children) {
      if (!isVectorItem(c)) continue
      // Stroke bounds: render bounds add the miter spread, which would leave a wide margin round sharp corners.
      const b = (isBoolGroup(c) ? (c.children.find((k) => k.data?.boolResult) ?? c) : c).getBounds('stroke', doc)
      if (!Number.isFinite(b.x) || (!b.width && !b.height)) continue
      const r = { x: b.x, y: b.y, width: b.width, height: b.height }
      box = box ? unite(box, r) : r
    }
    if (!box) return remove()
    const w = Math.max(64, Math.ceil(box.width + 2 * PAD))
    const h = Math.max(64, Math.ceil(box.height + 2 * PAD))
    const x0 = Math.floor(box.x + box.width / 2 - w / 2)
    const y0 = Math.floor(box.y + box.height / 2 - h / 2)
    for (const c of doc.children) c.set({ x: (c.x ?? 0) - x0, y: (c.y ?? 0) - y0 })
    doc.data = { ...doc.data, w, h }
    const k = doc.scaleX ?? 1
    const x = Math.round((card.x ?? 0) + (doc.x ?? 0) + x0 * k)
    const y = Math.round((card.y ?? 0) + (doc.y ?? 0) + y0 * k)
    card.set({ x, y, width: w * k, height: h * k })
    card.layout()
    doc.set({ x: 0, y: 0 })
    doc.hittable = false
    useVector.setState({ saving: true })
    try {
      const { stack, image } = await saveDoc(doc, { x, y, w: w * k, h: h * k + STRIP, label: card.stack.label })
      await this.cardShows(stack, image)
      const made = this.sync.cards.get(stack)
      if (made) this.undoable(made)
    } catch (e) {
      studio.set({ error: `Could not save the vector card: ${(e as Error).message}` })
    } finally {
      useVector.setState({ saving: false })
      remove()
    }
  }

  /** Resolves once the board shows `image` on the card (or after 10 s). */
  private cardShows(stack: string, image: string) {
    return new Promise<void>((resolve) => {
      const check = () => this.sync.cards.get(stack)?.stack.image?.id === image
      if (check()) return resolve()
      const timer = setTimeout(finish, 10000)
      const unsub = useStudio.subscribe(() => check() && finish())
      function finish() {
        clearTimeout(timer)
        unsub()
        resolve()
      }
    })
  }

  /** A new vector card made from paths in page coordinates (or an empty one of the given size); it opens when it
   *  arrives. */
  async createCard(paths: Path[], at: IPointData, size?: { w: number; h: number }) {
    let box = size ? { x: at.x - size.w / 2, y: at.y - size.h / 2, width: size.w, height: size.h } : null
    for (const p of paths) {
      const cs = G.parse(String(p.path ?? ''))
      const b = G.bounds(cs)
      if (!b) continue
      const sw = ((p.strokeWidth as number) ?? 0) / 2
      const r = { x: b.x - sw, y: b.y - sw, width: b.width + 2 * sw, height: b.height + 2 * sw }
      box = box ? unite(box, r) : r
    }
    if (!box) return
    const pad = paths.length ? PAD : 0
    const x = Math.floor(box.x - pad)
    const y = Math.floor(box.y - pad)
    const w = Math.max(64, Math.ceil(box.width + 2 * pad))
    const h = Math.max(64, Math.ceil(box.height + 2 * pad))
    for (const p of paths) {
      const cs = G.parse(String(p.path ?? ''))
      for (const c of cs) for (const n of c.nodes) (n.x -= x), (n.y -= y)
      p.path = G.toPathData(cs)
    }
    const doc = newDoc(w, h, paths)
    useVector.setState({ saving: true })
    try {
      const { stack, image } = await saveDoc(doc, { x, y, w, h: h + STRIP, label: nextVectorName() })
      await this.cardShows(stack, image)
      const card = this.sync.cards.get(stack)
      if (card) {
        this.undoable(card)
        this.app.editor.cancel()
        await this.enter(card)
      }
    } catch (e) {
      studio.set({ error: `Could not make the vector card: ${(e as Error).message}` })
    } finally {
      useVector.setState({ saving: false })
    }
  }

  /** Making a card is one undo step: undo closes it (if open) and takes it off the board as Delete does; redo puts it
   *  back. */
  private undoable(card: CardElement) {
    const parent = card.parent
    if (!parent) return
    this.sync.history.pushCustom({
      undo: () => {
        if (this.card === card) void this.leave()
        if (card.parent) this.sync.dropCard(card)
      },
      redo: () => {
        if (!card.parent) this.sync.restoreCard(card, parent)
      },
    })
  }

  /** An empty card drawn into (kinds/empty.tsx): a vector card with an artboard of its pixel size, saved as its first
   *  version and opened; with an SVG file, the SVG's items at the SVG's size (the card takes its aspect), not opened. */
  async fillEmpty(card: CardElement, file?: File) {
    const id = card.stack.id
    const px = card.stack.size ?? { w: 1024, h: 1024 }
    let doc: Group
    let aspect = 0
    try {
      if (file) {
        const r = await importSVG(await file.text())
        const note = skippedNote(r.skipped)
        if (note) studio.set({ error: note })
        if (!r.items.length) throw new Error('nothing in it could be imported')
        const w = Math.max(1, Math.round(r.w))
        const h = Math.max(1, Math.round(r.h))
        doc = newDoc(w, h, r.items)
        prepareDoc(doc)
        aspect = h / w
      } else doc = newDoc(px.w, px.h)
    } catch (e) {
      studio.set({ error: `Could not import the SVG: ${(e as Error).message}` })
      return
    }
    useVector.setState({ saving: true })
    try {
      const { image } = await saveDoc(doc, { stack: id })
      if (aspect) await api.patchBoard({ stacks: [{ id, h: Math.round(card.stack.w * aspect) + STRIP, ...(card.stack.label === 'Card' && file ? { label: file.name.replace(/\.svg$/i, '') } : {}) }] })
      await this.cardShows(id, image)
    } catch (e) {
      studio.set({ error: `Could not make the vector card: ${(e as Error).message}` })
      return
    } finally {
      useVector.setState({ saving: false })
    }
    const now = this.sync.cards.get(id)
    if (now && !file) await this.enter(now)
  }

  /** An empty vector card centred on a page point. */
  newCard(at: IPointData) {
    return this.createCard([], at, { w: 400, h: 400 })
  }

  // -- import and export -------------------------------------------------------------------------------------------------

  /** .svg files: into the open card when dropped on it (centred on `at`, a page point) or picked from its toolbar
   *  (`at` null: where they are in the SVG, so an exported card comes back on top of itself); else each one a new card
   *  at `at`. */
  async importFiles(files: File[], at: IPointData | null) {
    const notes = new Set<string>()
    try {
      let x = at?.x ?? 0
      for (const f of files) {
        const text = await f.text()
        const name = f.name.replace(/\.svg$/i, '')
        const inCard = this.doc && this.card && (!at || this.overCardAt(at))
        if (inCard) await this.importInto(text, name, at, notes)
        else {
          const w = await this.importCard(text, name, { x, y: at?.y ?? 0 }, notes)
          x += w + 40
        }
      }
      if (notes.size) studio.set({ error: [...notes].join('. ') })
    } catch (e) {
      studio.set({ error: `Could not import the SVG: ${(e as Error).message}` })
    }
  }

  /** An SVG's items added to the open doc as one undo step, selected: grouped (named after the file) when there are
   *  several. */
  private async importInto(text: string, name: string, at: IPointData | null, notes: Set<string>) {
    const doc = this.doc!
    const r = await importSVG(text)
    const note = skippedNote(r.skipped)
    if (note) notes.add(note)
    if (!r.items.length) throw new Error('nothing in it could be imported')
    let item: IUI
    if (r.items.length === 1) item = r.items[0]
    else {
      const g = new Group({ data: { vector: 1 }, name })
      g.add(r.items)
      item = g
    }
    if (at) {
      const p = doc.getInnerPoint(this.app.tree.zoomLayer.getWorldPoint(at))
      item.set({ x: (item.x ?? 0) + p.x - r.w / 2, y: (item.y ?? 0) + p.y - r.h / 2 })
    }
    this.sync.history.record([item], () => doc.add(item))
    prepareDoc({ children: [item] } as unknown as Group, false)
    this.app.editor.select(item)
    this.changed()
  }

  /** An SVG as a new vector card centred on a page point (artboard: the SVG's size; small icons are made larger).
   *  Returns its width. */
  private async importCard(text: string, name: string, at: IPointData, notes: Set<string>) {
    const probe = await importSVG(text)
    const long = Math.max(probe.w, probe.h)
    const r = long < 128 ? await importSVG(text, 256 / long) : probe
    const note = skippedNote(r.skipped)
    if (note) notes.add(note)
    if (!r.items.length) throw new Error('nothing in it could be imported')
    const w = Math.max(1, Math.round(r.w))
    const h = Math.max(1, Math.round(r.h))
    const doc = newDoc(w, h, r.items)
    prepareDoc(doc)
    useVector.setState({ saving: true })
    try {
      await saveDoc(doc, { x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2), w, h: h + STRIP, label: name || 'Vector' })
    } finally {
      useVector.setState({ saving: false })
    }
    return w
  }

  /** Pick .svg files (from the open card's toolbar: into it; from the board's menu: new cards at `at`). */
  pickSVG(at: IPointData | null) {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.svg,image/svg+xml'
    input.multiple = true
    input.onchange = () => {
      const files = [...(input.files ?? [])]
      if (files.length) void this.importFiles(files, at)
    }
    input.click()
  }

  /** What a card exports: the open doc as it is now, else its saved version's SVG. */
  async exportSource(card: CardElement): Promise<Source> {
    const name = fileName(card.stack.label || 'vector')
    if (card === this.card && this.doc) {
      refreshDoc(this.doc)
      const { w, h } = docSize(this.doc)
      return { svg: toSVG(this.doc), w, h, name }
    }
    const svg = card.stack.image?.svg
    if (!svg) throw new Error('This card has no SVG yet')
    return savedSource(svg, name)
  }

  async exportCard(card: CardElement, kind: ExportKind, scale = 1) {
    try {
      await exportFile(await this.exportSource(card), kind, scale)
    } catch (e) {
      studio.set({ error: `Could not export: ${(e as Error).message}` })
    }
  }

  /** A page point inside the open card (or on one of its items). */
  overCardAt(p: IPointData) {
    if (!this.card) return false
    const b = this.card.getBounds('box', 'page')
    if (p.x >= b.x && p.y >= b.y && p.x <= b.x + b.width && p.y <= b.y + b.height) return true
    return (this.doc?.children ?? []).some((c) => {
      const r = c.getBounds('render', 'page')
      return p.x >= r.x && p.y >= r.y && p.x <= r.x + r.width && p.y <= r.y + r.height
    })
  }

  // -- point editing ------------------------------------------------------------------------------------------------------

  editPath(path: Path, mode: 'move' | 'pen' = 'move') {
    this.editor.open(path, {
      mode,
      onClose: () => {
        this.editor.onWrite = null
        this.tools.refresh()
        this.changed()
        // Back in the card with the path selected (it may have been deleted).
        if (path.parent && this.inDoc(path)) {
          if (path.parent !== this.doc) this.app.editor.openGroup(path.parent as Group)
          this.app.editor.select(path)
        }
      },
    })
    this.editor.onPenDone = null
    // An operand of a boolean group: the result follows every edit.
    this.editor.onWrite = path.parent !== this.doc ? () => this.doc && refreshDoc(this.doc) : null
    this.snapPoints(path)
    this.lockBoard()
  }

  /** While editing points the board's own selection and hit testing are off. */
  private lockBoard() {
    this.app.editor.cancel()
    this.app.editor.hittable = false
    this.app.tree.hitChildren = false
    this.app.cursor = this.editor.mode === 'move' ? 'default' : 'crosshair'
  }

  private onTool(tool: Tool) {
    this.regions.pick(this.doc && isRegionTool(tool) ? tool : null)
    this.widths.reset()
    if (!this.editor.target) return
    if (tool === 'select') this.editor.setMode('move')
    else if (tool === 'pen') this.editor.setMode('pen')
    else if (tool !== 'hand') return this.editor.close()
    this.lockBoard()
  }

  // -- pointer ------------------------------------------------------------------------------------------------------------

  private down(e: PointerEvent) {
    if (e.middle || e.right || e.spaceKey) return
    this.pressed = true
    const tool = useTools.getState().tool
    if (tool === 'hand') return
    const w = { x: e.x, y: e.y }
    if (this.editor.target) {
      // A click outside an open card while editing points does nothing (the card stays open: Esc or a double-click
      // outside leaves it).
      if (this.card && this.editor.mode === 'move' && !this.overCard(e) && !this.editor.drawing) return
      this.editor.down(e)
      this.app.cursor = this.editor.cursorAt(w)
      return
    }
    if (tool === 'pen' || tool === 'pencil' || isShapeTool(tool)) {
      if (this.doc) return this.draw(tool, w)
      if (this.entering) return
      // No card open: a closed vector card opens and is drawn into; anywhere else a new card starts.
      const page = e.getPagePoint()
      const hit = this.sync.anyCardAt(page.x, page.y)
      // An empty card is drawn into: it becomes a vector card of its size, then opens.
      if (hit?.stack.kind === 'empty') {
        void this.fillEmpty(hit).then(() => this.card === hit && (tool === 'pen' || this.pressed) && this.draw(tool, w))
        return
      }
      if (hit && vectorKind(hit.stack) && (hit.stack.image?.doc || hit.stack.image?.svg)) {
        void this.enter(hit).then(() => this.card === hit && (tool === 'pen' || this.pressed) && this.draw(tool, w))
        return
      }
      this.startCard(page)
      return this.draw(tool, w)
    }
    if (this.doc && isRegionTool(tool)) return this.regions.down(e, tool)
    if (this.doc && tool === 'width') return this.widths.down(e)
    // A click outside the open card only deselects (Esc or a double-click outside leaves it).
    if (this.card && tool === 'select' && !this.inDoc(e.target as IUI) && !this.overCard(e)) this.app.editor.cancel()
  }

  private move(e: PointerEvent) {
    if (this.pencil) return this.pencilMove(e)
    if (this.shaping) return this.shapeMove(e)
    const tool = useTools.getState().tool
    if (this.doc && isRegionTool(tool) && !this.editor.target) return this.regions.move(e, tool)
    if (this.doc && tool === 'width' && !this.editor.target) return this.widths.move(e)
    if (!this.editor.target) return
    this.editor.move(e)
    if (!this.editor.drag) this.app.cursor = this.editor.cursorAt({ x: e.x, y: e.y })
  }

  private up() {
    this.pressed = false
    clearGuides()
    if (this.pencil) return this.pencilUp()
    if (this.shaping) return this.shapeUp()
    if (this.regions.busy) return this.regions.up()
    if (this.widths.busy) return this.widths.up()
    if (this.editor.target) this.editor.up()
  }

  /** Inside the open card's box (or on one of its paths, which may stick out). */
  private overCard(e: PointerEvent) {
    if (!this.card) return false
    if (this.inDoc(e.target as IUI)) return true
    const p = e.getPagePoint()
    const b = this.card.getBounds('box', 'page')
    if (p.x >= b.x && p.y >= b.y && p.x <= b.x + b.width && p.y <= b.y + b.height) return true
    // Paths drawn past the artboard count as the card too.
    for (const c of this.doc?.children ?? []) {
      const r = c.getBounds('render', 'page')
      if (p.x >= r.x - 6 && p.y >= r.y - 6 && p.x <= r.x + r.width + 6 && p.y <= r.y + r.height + 6) return true
    }
    return false
  }

  /** Double-click: open a vector card, edit a path's points, or a point-editor double-click. True when used. */
  doubleTap(e: PointerEvent): boolean {
    if (this.editor.target) {
      this.editor.doubleTap(e)
      return true
    }
    const t = e.target as IUI | null
    if (this.doc && t && this.inDoc(t)) {
      // From the doc down to what was hit: open the first closed group on the way and pick its child there, or edit
      // the points of the path once every group on the way is open.
      const chain: IUI[] = []
      for (let u: IUI | null | undefined = t; u && u !== this.doc; u = u.parent) chain.unshift(u)
      for (let i = 0; i < chain.length; i++) {
        const g = chain[i]
        if (isGroupItem(g) && !g.hitChildren && chain[i + 1] && !chain[i + 1].data?.boolResult) {
          this.app.editor.openGroup(g)
          // A repeat's copy or a text's glyph: its source or path.
          const next = chain[i + 1].data?.repCopies ? sourceOf(g) : chain[i + 1].data?.tpGlyphs ? guideOf(g) : chain[i + 1]
          if (next) this.app.editor.select(next)
          return true
        }
      }
      const last = chain[chain.length - 1]
      if (isVectorPath(last)) this.editPath(last)
      return true
    }
    let u: IUI | null | undefined = t
    while (u && !(u instanceof CardElement)) u = u.parent
    if (u instanceof CardElement && vectorKind(u.stack)) {
      if (u !== this.card) void this.enter(u)
      return true
    }
    return false
  }

  // -- pen ----------------------------------------------------------------------------------------------------------------

  /** A press of a vector tool in the open card (at a world point). */
  private draw(tool: Tool, w: IPointData) {
    if (tool === 'pen') this.penDown(w)
    else if (tool === 'pencil') this.pencilDown(w)
    else if (isShapeTool(tool)) this.shapeDown(w, tool)
  }

  /** A pen press with no path being edited: a new path in the open card. */
  private penDown(w: IPointData) {
    const path = vectorPath('', nextStyle('pen'))
    this.sync.history.record([path], () => this.doc!.add(path))
    this.editPath(path, 'pen')
    this.editor.onPenDone = () => this.dropIfEmpty(path)
    this.editor.penDown(w)
  }

  /** A pen path that ended with nothing drawn goes away. */
  private dropIfEmpty(path: Path) {
    if (String(path.path ?? '').trim()) return
    path.remove()
    this.sync.history.forget((el) => el === path)
    this.editor.close()
  }

  // -- pencil -------------------------------------------------------------------------------------------------------------

  private pencilDown(w: IPointData) {
    const doc = this.doc!
    const p = doc.getInnerPoint(w)
    const s = nextStyle('pen')
    const line = new Line({ points: [p.x, p.y, p.x, p.y], stroke: s.stroke ?? s.fill ?? '#ffffff', strokeWidth: s.stroke ? s.strokeWidth : 1, strokeCap: 'round', strokeJoin: 'round', hittable: false } as never)
    doc.add(line)
    const m = doc.worldTransform
    this.pencil = { line, pts: [p], px: 1 / (Math.hypot(m.a, m.b) || 1) }
  }

  private pencilMove(e: PointerEvent) {
    const s = this.pencil!
    if (!this.doc) return
    const p = this.doc.getInnerPoint({ x: e.x, y: e.y })
    const last = s.pts[s.pts.length - 1]
    if (Math.hypot(p.x - last.x, p.y - last.y) < 1.5 * s.px) return
    s.pts.push(p)
    s.line.points = s.pts.flatMap((q) => [q.x, q.y])
  }

  private pencilUp() {
    const s = this.pencil!
    this.pencil = null
    s.line.remove()
    if (s.pts.length < 2) return
    const c = G.fitFreehand(s.pts, 2.5 * s.px)
    const path = vectorPath(G.toPathData([c]), nextStyle('pen'))
    if (this.doc) this.sync.history.record([path], () => this.doc!.add(path))
  }

  // -- shapes -------------------------------------------------------------------------------------------------------------

  private shapeDown(w: IPointData, tool: ShapeTool) {
    const pts = pointsIn(this.doc!)
    const start = snapPoint(this.doc!, this.doc!.getInnerPoint(w), pts)
    const path = shapePath(tool, { x: start.x, y: start.y, w: 0, h: 0 }, nextStyle(familyOf(tool) ?? 'shape'))
    this.doc!.add(path)
    this.shaping = { path, tool, start, moved: false, pts }
  }

  /** Points the point editor snaps to: the other paths' (in the doc), and the edited path's own. */
  private snapPoints(path: Path) {
    const doc = this.doc
    if (!doc) {
      this.editor.snapper = null
      return
    }
    const others = pointsIn(doc, path)
    this.editor.snapper = (p, own) => {
      const d = this.doc
      if (!d || !path.parent) return p
      return fromDoc(d, path, snapPoint(d, toDoc(d, path, p), [...others, ...own.map((q) => toDoc(d, path, q))]))
    }
  }

  /** The box from the press to the pointer: Shift keeps it square (a line at 45° steps), Alt grows it from the press. */
  private shapeMove(e: PointerEvent) {
    const s = this.shaping!
    const raw = this.doc!.getInnerPoint({ x: e.x, y: e.y })
    const p = e.shiftKey ? raw : snapPoint(this.doc!, raw, s.pts)
    let dx = p.x - s.start.x
    let dy = p.y - s.start.y
    const px = 1 / (Math.hypot(this.doc!.worldTransform.a, this.doc!.worldTransform.b) || 1)
    if (!s.moved && Math.hypot(dx, dy) < 3 * px) return
    s.moved = true
    const line = s.tool === 'line' || s.tool === 'arrow'
    if (e.shiftKey) {
      if (line) {
        const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
        const l = Math.hypot(dx, dy)
        dx = Math.cos(a) * l
        dy = Math.sin(a) * l
      } else {
        const m = Math.max(Math.abs(dx), Math.abs(dy))
        dx = Math.sign(dx || 1) * m
        dy = Math.sign(dy || 1) * m
      }
    }
    let box: { x: number; y: number; w: number; h: number }
    if (line) box = e.altKey ? { x: s.start.x - dx, y: s.start.y - dy, w: 2 * dx, h: 2 * dy } : { x: s.start.x, y: s.start.y, w: dx, h: dy }
    else if (e.altKey) box = { x: s.start.x - Math.abs(dx), y: s.start.y - Math.abs(dy), w: 2 * Math.abs(dx), h: 2 * Math.abs(dy) }
    else box = { x: Math.min(s.start.x, s.start.x + dx), y: Math.min(s.start.y, s.start.y + dy), w: Math.abs(dx), h: Math.abs(dy) }
    setShape(s.path, box)
  }

  /** The shape is one undo step; the tool hands back to Select with it selected. A click makes a 100 × 100 one. */
  private shapeUp() {
    const s = this.shaping!
    this.shaping = null
    if (!s.moved) setShape(s.path, s.tool === 'line' || s.tool === 'arrow' ? { w: 100, h: 0 } : { w: 100, h: 100 })
    s.path.remove()
    this.sync.history.record([s.path], () => this.doc?.add(s.path))
    this.tools.set('select')
    this.app.editor.select(s.path)
    bumpVector()
  }

  // -- commands (the panel and the keys) -------------------------------------------------------------------------------

  // -- copy and paste ---------------------------------------------------------------------------------------------------

  /** The selected items, kept here for Ctrl+V (in this card or another open one). */
  copy(cut = false) {
    const sel = this.selection
    if (!sel.length || !this.card) return
    clipboard = { json: sel.map((u) => u.toJSON() as object), stack: this.card.stack.id, at: Date.now(), cut }
  }

  /** Items copied in a card since anything else was copied on the board. */
  canPaste() {
    return !!clipboard && !!this.doc && clipboard.at > (useStudio.getState().copied?.at ?? 0) && !hasMarkClipboardSince(clipboard.at)
  }

  /** Copies of `json` into `parent` (each above `after`'s place when given, else on top), moved by `by`; selected. One
   *  undo step. */
  private addCopies(json: object[], parent: Group, by: number, after?: IUI[]) {
    const made = json.map((j) => UI.one({ ...(j as Record<string, unknown>), id: undefined } as never))
    for (const m of made) m.set({ x: (m.x ?? 0) + by, y: (m.y ?? 0) + by })
    this.sync.history.record(made, () =>
      made.forEach((m, i) => {
        const at = after?.[i] ? parent.children.indexOf(after[i]) : -1
        if (at >= 0) parent.addAt(m, at + 1)
        else parent.add(m)
      }),
    )
    prepareDoc({ children: made } as unknown as Group, false)
    this.app.editor.select(made)
    this.changed()
  }

  /** Ctrl+V: into the opened group the selection is in, or the doc; moved a little when pasted into the card it was
   *  copied from (a cut comes back in place the first time). */
  paste() {
    const clip = clipboard
    const doc = this.doc
    if (!clip || !doc || !this.card) return
    const p = this.selection[0]?.parent
    const parent = p && p !== doc && isGroupItem(p) && p.hitChildren && this.inDoc(p) ? (p as Group) : doc
    this.addCopies(clip.json, parent, clip.stack === this.card.stack.id && !clip.cut ? NUDGE : 0)
    clip.cut = false
  }

  /** Ctrl+D: each selected item copied just above itself, moved a little. */
  duplicate() {
    const sel = this.selection
    if (!sel.length) return
    const parent = sel[0].parent as Group
    const same = sel.filter((u) => u.parent === parent).sort((a, b) => parent.children.indexOf(a) - parent.children.indexOf(b))
    this.addCopies(same.map((u) => u.toJSON() as object), parent, NUDGE, same)
  }

  /** Selected items of the open doc. */
  get selection(): IUI[] {
    return this.doc ? this.app.editor.list.filter((u) => this.inDoc(u)) : []
  }

  /** Select the open doc's top-level items (Ctrl+A). */
  selectAll() {
    if (this.doc) this.app.editor.select(this.doc.children.filter(isVectorItem))
  }

  deselect() {
    this.app.editor.cancel()
  }

  /** Delete the selected items (Delete). */
  deleteSelection() {
    if (this.selection.length) this.sync.deleteSelection()
  }

  boolean(op: BoolOp) {
    const sel = this.selection
    if (sel.length === 1 && isBoolGroup(sel[0])) setOp(sel[0], op, this.sync.history)
    else {
      const g = makeBoolean(sel, op, this.sync.history)
      if (!g) return
      this.app.editor.select(g)
    }
    this.changed()
  }

  /** Boolean groups → their result; several items → one path; a shape → a plain path with its corners; a repeat → one
   *  path of its source and copies; text on a path → its outlines (textToOutlines). */
  flatten() {
    if (this.selection.some(isTextPath)) return void this.textToOutlines()
    const sel = this.selection
    if (!sel.length) return
    const h = this.sync.history
    let flat: IUI | null
    if (sel.length === 1 && isBoolGroup(sel[0])) flat = flattenGroup(sel[0], h)
    else if (sel.length === 1 && isRepeat(sel[0])) flat = flattenRepeat(sel[0], h)
    else flat = flattenItems(sel, h)
    if (flat) this.app.editor.select(flat)
    this.changed()
  }

  /** Boolean groups give their operands back, plain groups their items, repeats their source and copies as items,
   *  text on a path its path. */
  ungroup() {
    const groups = this.selection.filter(isGroupItem)
    if (!groups.length) return
    const h = this.sync.history
    const out = groups.flatMap((g) => (isBoolGroup(g) ? ungroup(g, h) : isRepeat(g) ? expandRepeat(g, h) : isTextPath(g) ? detach(g, h) : ungroupPlain(g, h)))
    this.app.editor.select(out)
    this.changed()
  }

  /** Outline stroke: the selection's strokes become filled paths (outline.ts). */
  outlineStroke() {
    const sel = this.selection
    if (!sel.length) return
    this.app.editor.select(outlineItems(sel, this.sync.history))
    this.changed()
  }

  /** Text on a path → one path of its glyphs' outlines each (textOutline.ts), selected. The fonts are read from the
   *  server first; a text whose font the system doesn't have stays (and says so). */
  async textToOutlines() {
    const texts = this.selection.filter(isTextPath)
    if (!texts.length) return
    const out: IUI[] = []
    for (const g of texts) {
      const p = await outlineText(g, this.sync.history)
      if (p) out.push(p)
      else studio.set({ error: "This text's font could not be read from the system, so it stays text." })
    }
    if (out.length) this.app.editor.select(out)
    this.changed()
  }

  /** The selection's outline as a brush, saved in this browser (brushes.ts). Null when it has no area. */
  makeBrush(name: string, kind: Brush['kind']): Brush | null {
    const sel = this.selection
    const parent = sel[0]?.parent
    if (!sel.length || sel.some((u) => u.parent !== parent)) return null
    return saveBrush(name, kind, itemsOutline(sel))
  }

  /** One path → text on it (textPath.ts), selected. */
  textOnPath() {
    const sel = this.selection
    if (sel.length !== 1 || !isVectorPath(sel[0]) || isTextPath(sel[0].parent)) return
    const g = makeTextPath(sel[0], this.sync.history)
    if (g) this.app.editor.select(g)
    this.changed()
  }

  /** One item → a live repeat of it (repeat.ts), selected. Along a path: an item and a path (the path is the plain one
   *  of the two; with two paths, the one without a fill, or else the bigger one). */
  repeat(kind: RepeatSpec['kind']) {
    const sel = this.selection
    if (kind === 'path') {
      const guide = repeatGuideIn(sel)
      const item = guide && sel.find((u) => u !== guide)
      if (!guide || !item || isTextPath(item) || isTextPath(item.parent)) return
      const g = makeRepeatAlong(item, guide, this.sync.history)
      if (g) this.app.editor.select(g)
      this.changed()
      return
    }
    if (sel.length !== 1 || isTextPath(sel[0]) || isTextPath(sel[0].parent)) return
    const g = makeRepeat(sel[0], kind, this.sync.history)
    if (g) this.app.editor.select(g)
    this.changed()
  }

  /** The selection (siblings) → a plain group. */
  group() {
    const g = makeGroup(this.selection, this.sync.history)
    if (!g) return
    this.app.editor.select(g)
    this.changed()
  }

  /** Use as mask (structure.useAsMask), or set the type of selected masks. */
  mask(type?: MaskType) {
    const sel = this.selection
    if (type && sel.length && sel.every((u) => u.mask)) setMaskType(sel, type, this.sync.history)
    else {
      const out = useAsMask(sel, this.sync.history, type)
      if (out) this.app.editor.select(out)
    }
    this.changed()
  }

  align(how: Align) {
    if (!this.doc || !this.selection.length) return
    align(this.selection, how, this.doc, this.sync.history)
    this.changed()
  }

  distribute(axis: 'x' | 'y') {
    if (!this.doc) return
    distribute(this.selection, axis, this.doc, this.sync.history)
    this.changed()
  }

  /** The layers list: drop an item into a group (or the doc) at a place among its children. */
  moveLayer(u: IUI, parent: Group, index: number) {
    if (moveLayer(u, parent, index, this.sync.history)) this.changed()
  }

  /** The layers list: rename, hide or lock an item (one undo step each). */
  setLayer(u: IUI, props: { name?: string; visible?: boolean; locked?: boolean }) {
    this.sync.history.record([u], () => u.set(props as never))
    if (props.visible === false || props.locked) this.app.editor.select(this.selection.filter((s) => s !== u))
    this.changed()
  }

  /** The layers list: select an item (opening the groups it is in), or add it to the selection. */
  pick(u: IUI, add: boolean) {
    if (!this.doc || !this.inDoc(u)) return
    for (let p = u.parent; p && p !== this.doc; p = p.parent) if (isGroupItem(p) && !p.hitChildren) this.app.editor.openGroup(p as Group)
    const now = this.selection
    this.app.editor.select(add ? (now.includes(u) ? now.filter((s) => s !== u) : [...now, u]) : u)
  }

  /** The rotation origin of an item, as fractions of its box (the centre when unset). */
  rotationOrigin(u: IUI): G.Pt {
    const r = (u.editConfig as { rotateAround?: { x: number; y: number } } | undefined)?.rotateAround
    return r && typeof r === 'object' ? { x: r.x, y: r.y } : { x: 0.5, y: 0.5 }
  }

  /** Move an item's rotation origin (null: back to the centre); `commit` ends the drag as one undo step. */
  setRotationOrigin(u: IUI, p: G.Pt | null, commit: boolean) {
    if (!this.originSnap) {
      this.originSnap = this.sync.history.snapshot([u])
      for (const s of this.originSnap) if (!('editConfig' in s.props)) s.props.editConfig = undefined
    }
    const cfg = { ...((u.editConfig as Record<string, unknown> | undefined) ?? {}) }
    if (p) cfg.rotateAround = { type: 'percent', x: +p.x.toFixed(4), y: +p.y.toFixed(4) }
    else delete cfg.rotateAround
    u.editConfig = (Object.keys(cfg).length ? cfg : undefined) as never
    if (commit) {
      this.sync.history.commit(this.originSnap)
      this.originSnap = null
    }
    bumpVector()
  }

  private originSnap: ReturnType<History['snapshot']> | null = null

  /** A change from the panel to the selected paths, kept live while a field is being edited: endEdit() makes it one
   *  undo step. */
  edit(paths: Path[], fn: (p: Path) => void) {
    if (!this.editSnap) {
      this.editSnap = this.sync.history.snapshot(paths)
      // A style the path didn't have yet is put back as unset on undo (the snapshot only holds what it had).
      for (const s of this.editSnap) for (const k of STYLE_KEYS) if (!(k in s.props)) s.props[k] = undefined
    }
    for (const p of paths) fn(p)
    this.changed()
  }

  endEdit() {
    if (this.editSnap) this.sync.history.commit(this.editSnap)
    this.editSnap = null
    this.turned = null
  }

  // -- transform (the Design panel) -------------------------------------------------------------------------------------

  /** The box round items in doc units (null: nothing with a size). */
  boxOf(items: IUI[]): G.Rect | null {
    const doc = this.doc
    if (!doc) return null
    const boxes = items.map((u) => itemBox(u, doc)).filter((b): b is G.Rect => !!b)
    return boxes.length ? union(boxes) : null
  }

  /** A transform from the panel, kept live like edit(): the items and what is inside them are recorded, so endEdit()
   *  makes it one undo step. */
  private transformEdit(items: IUI[], fn: () => void) {
    if (!this.editSnap) {
      const all: IUI[] = []
      const walk = (u: IUI) => {
        all.push(u)
        for (const c of layerChildren(u)) walk(c)
        const r = isBoolGroup(u) ? resultOf(u) : null
        if (r) all.push(r)
      }
      items.forEach(walk)
      this.editSnap = this.sync.history.snapshot(all)
    }
    fn()
    this.changed()
  }

  /** Move or resize the items' box (doc units): X and Y move it; W and H scale it about its top left corner (with
   *  `lock`, both by the same factor). Paths take the new size into their points (strokes keep their width). */
  setBox(items: IUI[], to: { x?: number; y?: number; w?: number; h?: number }, lock = false) {
    const doc = this.doc
    const b = this.boxOf(items)
    if (!doc || !b) return
    this.transformEdit(items, () => {
      if (to.x !== undefined || to.y !== undefined) {
        const dx = to.x === undefined ? 0 : to.x - b.x
        const dy = to.y === undefined ? 0 : to.y - b.y
        for (const u of items) moveBy(u, dx, dy, doc)
        return
      }
      let sx = to.w !== undefined && b.width > 1e-6 ? Math.max(0.01, to.w) / b.width : 1
      let sy = to.h !== undefined && b.height > 1e-6 ? Math.max(0.01, to.h) / b.height : 1
      if (lock) {
        if (to.w !== undefined && b.height > 1e-6) sy = sx
        else if (to.h !== undefined && b.width > 1e-6) sx = sy
      }
      if (sx === 1 && sy === 1) return
      const o = doc.getWorldPoint({ x: b.x, y: b.y })
      for (const u of items) {
        u.transformWorld(aboutPoint(o, sx, 0, 0, sy), true)
        this.refitIn(u)
      }
    })
  }

  /** The rotation the panel shows: the items' own when they all have the same, else null. */
  rotationOf(items: IUI[]): number | null {
    const rs = new Set(items.map((u) => Math.round((u.rotation ?? 0) * 100) / 100))
    return rs.size === 1 ? [...rs][0] : null
  }

  /** The rotation shown when the current turn began (several items with different rotations: from 0). */
  private turned: number | null = null

  /** Turn to `deg`: one item about its rotation origin, several together about the middle of their box. */
  setRotation(items: IUI[], deg: number) {
    const doc = this.doc
    const b = this.boxOf(items)
    if (!doc || !b) return
    this.transformEdit(items, () => {
      if (this.turned === null) this.turned = this.rotationOf(items) ?? 0
      const by = deg - this.turned
      this.turned = deg
      if (!by) return
      let c = doc.getWorldPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
      if (items.length === 1) {
        const u = items[0]
        const f = this.rotationOrigin(u)
        const box = u.__layout.boxBounds
        c = u.getWorldPointByBox({ x: f.x * box.width, y: f.y * box.height })
      }
      const a = (by * Math.PI) / 180
      const cos = Math.cos(a)
      const sin = Math.sin(a)
      for (const u of items) u.transformWorld(aboutPoint(c, cos, sin, -sin, cos), false)
    })
  }

  /** Flip across the middle of the items' box (as a mirror: live shapes keep their settings). One undo step. */
  flip(items: IUI[], axis: 'x' | 'y') {
    const doc = this.doc
    const b = this.boxOf(items)
    if (!doc || !b) return
    const c = doc.getWorldPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
    this.transformEdit(items, () => {
      for (const u of items) u.transformWorld(aboutPoint(c, axis === 'x' ? -1 : 1, 0, 0, axis === 'y' ? -1 : 1), false)
    })
    this.endEdit()
  }

  /** Live shapes and rounded paths in an item take its new size into their parameters (as after a resize with the
   *  board's handles). */
  private refitIn(u: IUI) {
    if (isVectorPath(u)) refit(u)
    else if (isGroupItem(u)) u.children.forEach((c) => this.refitIn(c))
  }

  private editSnap: ReturnType<History['snapshot']> | null = null

  // -- keys ---------------------------------------------------------------------------------------------------------------

  /** Keys for an open card or point editing; true when used. */
  onKey(e: KeyboardEvent): boolean {
    if (this.editor.target) {
      if (this.editor.key(e)) {
        if (this.editor.target) this.lockBoard()
        return true
      }
      return false
    }
    if (!this.card) return false
    const mod = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    const sel = this.selection
    if (e.key === 'Escape') {
      // In an opened group: back to the group.
      const parent = sel[0]?.parent
      if (parent && isGroupItem(parent) && parent !== this.doc) {
        this.app.editor.closeGroup(parent)
        this.app.editor.select(parent)
      }
      else if (useTools.getState().tool !== 'select') this.tools.set('select')
      else void this.leave()
      return true
    }
    if (e.key === 'Enter' && sel.length === 1) {
      if (isVectorPath(sel[0])) this.editPath(sel[0])
      else if (isGroupItem(sel[0])) {
        this.app.editor.openGroup(sel[0])
        const first = sel[0].children.find((c) => !c.data?.boolResult)
        if (first) this.app.editor.select(first)
      }
      return true
    }
    if (mod && k === 'a') {
      this.selectAll()
      return true
    }
    if (mod && !e.altKey && !e.shiftKey && (k === 'c' || k === 'x') && sel.length) {
      this.copy(k === 'x')
      if (k === 'x') this.sync.deleteSelection()
      return true
    }
    if (mod && !e.altKey && !e.shiftKey && k === 'v' && this.canPaste()) return this.paste(), true
    if (mod && !e.altKey && !e.shiftKey && k === 'd') return sel.length && this.duplicate(), true
    if (useTools.getState().tool === 'width' && this.widths.key(e)) return true
    if (mod && e.altKey && e.code === 'KeyM') return this.mask(), true
    if (mod && !e.altKey && e.code === 'KeyG') return e.shiftKey ? this.ungroup() : this.group(), true
    if (mod && e.altKey) {
      const op = ({ u: 'unite', s: 'subtract', i: 'intersect', x: 'exclude' } as Record<string, BoolOp>)[e.code.replace('Key', '').toLowerCase()]
      if (op) {
        this.boolean(op)
        return true
      }
    }
    if (mod && !e.shiftKey && k === 'e') return this.flatten(), true
    if (mod && e.altKey && e.code === 'KeyO') return this.outlineStroke(), true
    if (mod && e.shiftKey && !e.altKey && e.code === 'KeyO') return void this.textToOutlines(), true
    // The card's tool keys (CARD_TOOLS) are picked by the board's key handler.
    return false
  }
}

/** The matrix (a b c d) applied about a world point: what the panel's transforms do on screen. The card is never turned,
 *  so on screen is in the doc's axes. */
function aboutPoint(o: IPointData, a: number, b: number, c: number, d: number) {
  return { a, b, c, d, e: o.x - a * o.x - c * o.y, f: o.y - b * o.x - d * o.y }
}

/** A card whose versions hold vector documents (its kind's media). */
const vectorKind = (s: Pick<BoardStack, 'kind'>) => kindSpec(s.kind).media === 'vector'

/** "Vector N", one past the highest N on the board. */
function nextVectorName() {
  let n = 0
  for (const s of Object.values(studio.get().stacks)) {
    const m = vectorKind(s) ? /^Vector (\d+)$/.exec(s.label) : null
    if (m) n = Math.max(n, Number(m[1]))
  }
  return `Vector ${n + 1}`
}

function unite(a: G.Rect, b: G.Rect): G.Rect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
}

export { useEdit }

/** The path a repeat along a path follows, of two selected siblings: the plain path of the two; with two paths, the
 *  one without a fill, or else the bigger one. Null when there is none. */
export function repeatGuideIn(sel: IUI[]): Path | null {
  if (sel.length !== 2 || sel[0].parent !== sel[1].parent) return null
  const paths = sel.filter(isVectorPath)
  if (!paths.length) return null
  if (paths.length === 1) return paths[0]
  const bare = paths.filter((p) => kindOf(p.fill) === 'none')
  if (bare.length === 1) return bare[0] as Path
  const size = (p: IUI) => {
    const b = p.getBounds('box', p.parent ?? undefined)
    return Math.hypot(b.width, b.height)
  }
  return (size(paths[0]) >= size(paths[1]) ? paths[0] : paths[1]) as Path
}
