/** Two-way sync between the server's board (source of truth) and the Leafer tree: the same rules as canvas/sync.ts
 *  for tldraw.
 *  Server → canvas: reconcile() adds, updates and removes cards and frames by id, skipping what the user is changing
 *  here, and loads each card's drawing layer for the version it shows (tldraw layers are converted, convert.ts).
 *  Canvas → server: moves, resizes, frame changes, deletes, drawing layers and free shapes go as one patch 400 ms
 *  after the last change, once the pointer is up. Every user change goes through `history` (undo/redo). */
import { DragEvent, Frame, PointerEvent, type App, type Group, type IUI } from 'leafer-editor'
import { api, currentProjectId } from '../lib/api'
import { caps, type Board, type BoardPatch, type BoardStack } from '../lib/types'
import { CANVAS } from '../lib/palette'
import { CardElement, cardH, cardPictureUrls, storedH } from './card'
import { FOLDER_H, FOLDER_W, FolderBadge } from './folder'
import { evictUrls } from './pictures'
import { History } from './history'
import { isLeaferRecord, isMark, isOldRecord, markFromRecord, serialize } from './marks'
import { convertRecords } from './convert'

const differs = (a: number | undefined, b: number) => Math.abs((a ?? 0) - b) > 0.01

/** Saved Leafer marks as elements (old ones brought up to date: marks.ts markFromRecord). */
const leaferMarks = (recs: unknown[]) => recs.map(markFromRecord).filter((u): u is IUI => !!u)
export const newFrameId = () => Math.random().toString(36).slice(2, 10)

/** The card whose drawing layer holds this element (null: a free shape, or not a mark). */
export function cardOf(ui: IUI | null | undefined): CardElement | null {
  for (let u = ui?.parent; u; u = u.parent) if (u instanceof CardElement) return u
  return null
}

export class LeaferSync {
  readonly cards = new Map<string, CardElement>()
  readonly frames = new Map<string, Frame>()
  readonly history: History
  /** Cards and frames changed here and not sent yet (they keep their local state over the server's). */
  private dirty = new Set<IUI>()
  private inFlight = new Set<IUI>()
  private layerDirty = new Set<CardElement>()
  private layerInFlight = new Set<CardElement>()
  private extraDirty = false
  private loadedExtra = false
  private deletedFrames = new Set<string>()
  /** Cards deleted here: not drawn again until the server has them hidden. */
  private hidden = new Map<string, number>()
  private toHide = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private pointerDown = false
  private project = currentProjectId()
  private offs: (() => void)[] = []

  constructor(
    private app: App,
    private onError: (e: string) => void,
    /** Marks changed (components that show them re-read). */
    private onMarks: () => void,
  ) {
    this.history = new History((els, parents) => this.touchedByHistory(els, parents))
    const ids = [
      app.on_(PointerEvent.DOWN, () => {
        this.pointerDown = true
        this.history.beginGesture([...app.editor.list])
      }),
      app.on_(PointerEvent.UP, () => {
        this.pointerDown = false
        this.history.endGesture()
        this.schedule()
      }),
      app.on_(DragEvent.END, () => this.dropped()),
    ]
    this.offs.push(() => app.off_(ids))
    // Every move and resize the editor makes on the selection.
    const onChange = () => {
      for (const ui of app.editor.list) {
        if (ui instanceof CardElement) ui.layout()
        this.touch(ui)
      }
    }
    const eids = app.editor.on_(['editor.move', 'editor.scale'], onChange)
    // Text typed in a text mark or a sticky note (Leafer's text editor).
    const tids = app.editor.on_(['innerEditor.before_open', 'innerEditor.close'], (e: { type: string; editTarget: IUI }) => {
      const mark = isMark(e.editTarget) ? e.editTarget : e.editTarget.parent && isMark(e.editTarget.parent) ? e.editTarget.parent : null
      if (!mark) return
      if (e.type === 'innerEditor.before_open') return this.history.beginGesture([mark])
      // An empty text mark goes away (as in tldraw).
      if (mark.data?.kind === 'text' && !String((mark as unknown as { text?: string }).text ?? '').trim()) {
        const card = cardOf(mark)
        mark.remove()
        if (card) this.layerDirty.add(card)
        else this.extraDirty = true
        this.schedule()
      } else this.touch(mark)
      this.history.endGesture()
      this.onMarks()
    })
    this.offs.push(() => app.editor.off_([eids, tids]))
    const hide = () => void this.flush(true)
    addEventListener('pagehide', hide)
    this.offs.push(() => removeEventListener('pagehide', hide))
  }

  dispose() {
    void this.flush(true)
    for (const off of this.offs) off()
    if (this.timer) clearTimeout(this.timer)
  }

  schedule() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), 400)
  }

  /** Something changed here: a card or frame, or a mark (its layer or the free shapes). */
  touch(ui: IUI) {
    if (ui instanceof CardElement || ui instanceof Frame) this.dirty.add(ui)
    else if (isMark(ui)) {
      const card = cardOf(ui)
      if (card) this.layerDirty.add(card)
      else this.extraDirty = true
      this.onMarks()
    }
    this.schedule()
  }

  /** A card's drawing layer changed (marks added, removed or edited). */
  touchLayer(card: CardElement) {
    this.layerDirty.add(card)
    this.onMarks()
    this.schedule()
  }

  /** The free shapes changed. */
  touchFree() {
    this.extraDirty = true
    this.onMarks()
    this.schedule()
  }

  /** After an undo or redo: everything it put back, and every layer it touched. */
  private touchedByHistory(els: IUI[], parents: IUI[]) {
    for (const el of els) {
      if (el instanceof CardElement) {
        if (el.parent) {
          this.cards.set(el.stack.id, el)
          this.hidden.delete(el.stack.id)
          this.toHide.delete(el.stack.id)
          el.layout()
          this.dirty.add(el)
        } else {
          this.cards.delete(el.stack.id)
          this.hide(el.stack.id)
        }
      } else if (el instanceof Frame) {
        const id = el.data?.frameId as string
        if (el.parent) {
          this.frames.set(id, el)
          this.deletedFrames.delete(id)
          this.dirty.add(el)
        } else {
          this.frames.delete(id)
          this.deletedFrames.add(id)
        }
      }
    }
    for (const p of parents) {
      if (p.name === 'marks' && p.parent?.parent instanceof CardElement) this.layerDirty.add(p.parent.parent)
      else if (els.some(isMark)) this.extraDirty = true
    }
    for (const el of els) if (isMark(el) && el.parent) this.touch(el)
    this.app.editor.cancel()
    this.onMarks()
    this.schedule()
  }

  /** A card put back from the Archive: drawn again with the next board, even if it was deleted moments ago. */
  restored(id: string) {
    this.hidden.delete(id)
    this.toHide.delete(id)
  }

  private hide(id: string) {
    this.toHide.add(id)
    this.hidden.set(id, Date.now())
  }

  /** The card whose picture is under a page point (topmost), if it takes marks. */
  cardAt(x: number, y: number): CardElement | null {
    let hit: CardElement | null = null
    for (const c of this.cards.values()) {
      if (!c.takesMarks) continue
      const b = c.clip.getBounds('box', 'page')
      if (x >= b.x && y >= b.y && x <= b.x + b.width && y <= b.y + b.height) hit = c
    }
    return hit
  }

  /** Any card under a page point (topmost), image or not. */
  anyCardAt(x: number, y: number): CardElement | null {
    let hit: CardElement | null = null
    for (const c of this.cards.values()) {
      const b = c.getBounds('box', 'page')
      if (x >= b.x && y >= b.y && x <= b.x + b.width && y <= b.y + b.height) hit = c
    }
    return hit
  }

  frameAt(x: number, y: number): Frame | null {
    let hit: Frame | null = null
    for (const f of this.frames.values()) {
      const b = f.getBounds('box', 'page')
      if (x >= b.x && y >= b.y && x <= b.x + b.width && y <= b.y + b.height) hit = f
    }
    return hit
  }

  /** Free shapes (marks not on a card). */
  freeShapes(): IUI[] {
    return this.app.tree.children.filter(isMark)
  }

  /** After a drag: cards join or leave frames, marks join or leave cards (they keep their page position). */
  private dropped() {
    const tree = this.app.tree
    const moved = [...this.app.editor.list]
    for (const ui of moved) {
      const b = ui.getBounds('box', 'page')
      const cx = b.x + b.width / 2
      const cy = b.y + b.height / 2
      if (ui instanceof CardElement) {
        const parent = this.frameAt(cx, cy) ?? tree
        if (ui.parent === parent) continue
        this.history.record([ui], () => ui.dropTo(parent))
        if (parent instanceof Frame && parent.data?.collapsed) {
          ui.visible = false
          this.refreshFolderBadge(parent)
          this.evictUnreferenced(cardPictureUrls(ui.stack, 'full'))
        } else {
          ui.visible = true
        }
        this.dirty.add(ui)
      } else if (isMark(ui)) {
        const card = this.cardAt(cx, cy)
        const from = cardOf(ui)
        if (card === from) continue
        this.history.record([ui], () => ui.dropTo(card ? card.marks : tree))
        if (from) this.layerDirty.add(from)
        this.touch(ui)
      }
    }
    this.schedule()
  }

  /** Delete the selection: cards are hidden on the server (as with tldraw), frames removed (their cards stay put),
   *  marks removed. One undo step. */
  deleteSelection() {
    const list = [...this.app.editor.list]
    const frameChildren = list.filter((u): u is Frame => u instanceof Frame).flatMap((f) => f.children.filter((c) => !(c instanceof FolderBadge)))
    const stale: string[] = []
    this.history.record([...list, ...frameChildren], () => {
      for (const ui of list) {
        if (ui instanceof CardElement) {
          this.hide(ui.stack.id)
          this.cards.delete(ui.stack.id)
          ui.remove()
          stale.push(...cardPictureUrls(ui.stack, 'full'))
        } else if (ui instanceof Frame) {
          const id = ui.data?.frameId as string
          for (const child of [...ui.children]) {
            if (child instanceof FolderBadge) {
              child.remove()
              continue
            }
            child.visible = true
            child.dropTo(this.app.tree)
            this.dirty.add(child)
          }
          this.deletedFrames.add(id)
          this.frames.delete(id)
          ui.remove()
        } else if (isMark(ui)) {
          const card = cardOf(ui)
          ui.remove()
          if (card) this.layerDirty.add(card)
          else this.extraDirty = true
        } else if (ui.data?.vector) ui.remove() // a path in an open vector card (saved when the card closes)
      }
    })
    this.app.editor.cancel()
    this.evictUnreferenced(stale)
    this.onMarks()
    this.schedule()
  }

  /** Undo and redo of making a card here (a new vector card): it goes as Delete takes it (hidden on the server), and
   *  comes back where it was. */
  dropCard(card: CardElement) {
    this.hide(card.stack.id)
    this.cards.delete(card.stack.id)
    card.remove()
    this.evictUnreferenced(cardPictureUrls(card.stack, 'full'))
    this.app.editor.cancel()
    this.schedule()
  }

  /** Close cached bitmaps for URLs no remaining card on the board references. */
  private evictUnreferenced(urls: string[]) {
    if (!urls.length) return
    const active = new Set<string>()
    for (const c of this.cards.values()) for (const u of cardPictureUrls(c.stack, 'full')) active.add(u)
    const unused = urls.filter((u) => !active.has(u))
    if (unused.length) evictUrls(unused)
  }

  restoreCard(card: CardElement, parent: IUI) {
    ;(parent as unknown as Group).add(card)
    this.cards.set(card.stack.id, card)
    this.hidden.delete(card.stack.id)
    this.toHide.delete(card.stack.id)
    card.layout()
    this.dirty.add(card)
    this.schedule()
  }

  /** A frame drawn here: cards whose centre is inside join it. */
  addFrame(x: number, y: number, w: number, h: number, name: string) {
    const frame = new Frame({ x, y, width: w, height: h, name, fill: CANVAS.frame, stroke: CANVAS.frameLine, cornerRadius: 12, overflow: 'show', data: { frameId: newFrameId() }, editable: true })
    const inside = [...this.cards.values()].filter((c) => {
      if (c.parent instanceof Frame) return false
      const b = c.getBounds('box', 'page')
      const cx = b.x + b.width / 2
      const cy = b.y + b.height / 2
      return cx >= x && cy >= y && cx <= x + w && cy <= y + h
    })
    this.history.record([frame, ...inside], () => {
      this.app.tree.addAt(frame, 0)
      for (const c of inside) c.dropTo(frame)
    })
    this.frames.set(frame.data!.frameId as string, frame)
    this.dirty.add(frame)
    for (const c of inside) this.dirty.add(c)
    this.schedule()
    return frame
  }

  renameFrame(frame: Frame, name: string) {
    this.history.record([frame], () => frame.set({ name }))
    this.dirty.add(frame)
    this.schedule()
  }

  /** Update the item-count badge inside a collapsed folder. */
  refreshFolderBadge(frame: Frame) {
    const count = frame.children.filter((c) => c instanceof CardElement).length
    let badge = frame.children.find((c): c is FolderBadge => c instanceof FolderBadge)
    if (frame.data?.collapsed) {
      if (!badge) {
        badge = FolderBadge.make(count)
        frame.add(badge)
      } else {
        badge.count = count
        badge.forceRender()
      }
    } else if (badge) {
      badge.remove()
    }
  }

  /** Apply collapsed (folder icon, children hidden) or expanded (normal frame, children restored) visual state. */
  applyFolderState(frame: Frame, collapsed: boolean, expandedW?: number, expandedH?: number) {
    const data = (frame.data ??= {})
    const curW = expandedW ?? (typeof data.expandedW === 'number' ? data.expandedW : (frame.width ?? 800))
    const curH = expandedH ?? (typeof data.expandedH === 'number' ? data.expandedH : (frame.height ?? 600))
    data.expandedW = curW
    data.expandedH = curH
    data.collapsed = collapsed
    const stale: string[] = []
    if (collapsed) {
      frame.set({ width: FOLDER_W, height: FOLDER_H, fill: 'transparent', stroke: 'transparent', overflow: 'hide' })
      frame.editConfig = { resizeable: false }
      for (const child of frame.children) {
        if (child instanceof FolderBadge) continue
        child.visible = false
        if (child instanceof CardElement) stale.push(...cardPictureUrls(child.stack, 'full'))
      }
    } else {
      frame.set({ width: curW, height: curH, fill: CANVAS.frame, stroke: CANVAS.frameLine, overflow: 'show' })
      frame.editConfig = { resizeable: true }
      for (const child of frame.children) {
        if (child instanceof FolderBadge) continue
        child.visible = true
      }
    }
    this.refreshFolderBadge(frame)
    if (stale.length) this.evictUnreferenced(stale)
  }

  /** Collapse a frame into a folder (hiding its cards and releasing their RAM) or expand it back. */
  toggleFolder(frame: Frame, collapsed = !frame.data?.collapsed) {
    this.applyFolderState(frame, collapsed)
    this.saveLocalCollapsed(frame.data?.frameId as string, collapsed)
    this.dirty.add(frame)
    this.schedule()
  }

  private localCollapsed(): Set<string> {
    try {
      return new Set(JSON.parse(localStorage.getItem(`studio.collapsed.${this.project}`) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  }

  private saveLocalCollapsed(id: string | undefined, collapsed: boolean) {
    if (!id) return
    const set = this.localCollapsed()
    if (collapsed) set.add(id)
    else set.delete(id)
    try {
      localStorage.setItem(`studio.collapsed.${this.project}`, JSON.stringify([...set]))
    } catch {
      /* storage unavailable */
    }
  }

  /** Create a new folder on the canvas (optionally wrapping selected cards and collapsing them). */
  addFolder(x: number, y: number, name = 'Pictures', cards: CardElement[] = [], collapse = true) {
    let fx = x
    let fy = y
    let fw = 800
    let fh = 600
    if (cards.length) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const c of cards) {
        const b = c.getBounds('box', 'page')
        minX = Math.min(minX, b.x)
        minY = Math.min(minY, b.y)
        maxX = Math.max(maxX, b.x + b.width)
        maxY = Math.max(maxY, b.y + b.height)
      }
      fx = minX - 24
      fy = minY - 24
      fw = Math.max(320, maxX - minX + 48)
      fh = Math.max(240, maxY - minY + 48)
    }
    const frame = new Frame({ x: fx, y: fy, width: fw, height: fh, name, fill: CANVAS.frame, stroke: CANVAS.frameLine, cornerRadius: 12, overflow: 'show', data: { frameId: newFrameId(), expandedW: fw, expandedH: fh, collapsed: false }, editable: true })
    this.history.record([frame, ...cards], () => {
      this.app.tree.addAt(frame, 0)
      for (const c of cards) c.dropTo(frame)
    })
    this.frames.set(frame.data!.frameId as string, frame)
    if (collapse) {
      this.applyFolderState(frame, true, fw, fh)
      this.saveLocalCollapsed(frame.data!.frameId as string, true)
    }
    this.dirty.add(frame)
    for (const c of cards) this.dirty.add(c)
    this.app.editor.select(frame)
    this.schedule()
    return frame
  }

  /** The patch entry saving a card's drawing layer. */
  private layerPatch(card: CardElement) {
    if (!card.layer.image || !card.parent) return null
    const stamp = Date.now()
    card.layer.stamp = stamp
    if (!card.layer.w) card.layer.w = card.width ?? 1
    return { stack: card.stack.id, image: card.layer.image, w: card.layer.w, stamp, records: serialize(card.marks.children) }
  }

  /** Send the collected user edits as one patch (waits while the pointer is down, unless the window is closing). */
  async flush(closing = false) {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!closing && (this.pointerDown || this.app.editor.innerEditing)) return this.schedule()
    const patch: BoardPatch = { stacks: [], frames: [], deleteFrames: [...this.deletedFrames] }
    for (const id of this.toHide) patch.stacks!.push({ id, hidden: true })
    const cards = new Set<CardElement>()
    for (const ui of this.dirty) {
      if (ui instanceof CardElement) cards.add(ui)
      else if (ui instanceof Frame && ui.parent) {
        const collapsed = !!ui.data?.collapsed
        const w = (collapsed && typeof ui.data?.expandedW === 'number' ? ui.data.expandedW : ui.width) ?? 0
        const h = (collapsed && typeof ui.data?.expandedH === 'number' ? ui.data.expandedH : ui.height) ?? 0
        patch.frames!.push({ id: ui.data?.frameId as string, name: ui.name ?? '', x: ui.x ?? 0, y: ui.y ?? 0, w, h, collapsed })
        // Its cards keep frame-local positions, so their page positions changed too.
        for (const c of ui.children) if (c instanceof CardElement) cards.add(c)
      }
    }
    for (const c of cards) {
      if (!c.parent) continue
      const b = c.getBounds('box', 'page')
      const frame = c.parent instanceof Frame ? (c.parent.data?.frameId as string) : null
      patch.stacks!.push({ id: c.stack.id, x: b.x, y: b.y, w: c.width ?? 0, h: storedH(c.stack.kind, c.height ?? 0), frame, hidden: false })
    }
    const layers = [...this.layerDirty]
    for (const card of layers) {
      const l = this.layerPatch(card)
      if (!l) continue
      ;(patch.marks ??= []).push(l)
      this.layerInFlight.add(card)
    }
    if (this.extraDirty) patch.extra = serialize(this.freeShapes())
    const nothing = !patch.stacks!.length && !patch.frames!.length && !patch.deleteFrames!.length && !patch.marks && !patch.extra
    const sent = [...this.dirty]
    for (const ui of sent) this.inFlight.add(ui)
    this.dirty.clear()
    this.toHide.clear()
    this.deletedFrames.clear()
    this.layerDirty.clear()
    this.extraDirty = false
    if (nothing) {
      for (const ui of sent) this.inFlight.delete(ui)
      return
    }
    try {
      await api.patchBoard(patch, closing, this.project)
    } catch (e) {
      this.onError((e as Error).message)
    } finally {
      for (const ui of sent) this.inFlight.delete(ui)
      for (const card of layers) this.layerInFlight.delete(card)
    }
  }

  /** Make the card's drawing layer the one of the image it shows now. */
  private loadLayer(card: CardElement, s: BoardStack) {
    card.marks.clear()
    card.layer = { image: s.image?.id ?? '', stamp: s.marks?.stamp ?? 0, w: s.marks?.w || s.w }
    const recs = (s.marks?.records ?? []) as unknown[]
    const els = recs.length && isLeaferRecord(recs[0]) ? leaferMarks(recs) : convertRecords(recs, (parent) => parent === `shape:s-${s.id}`, () => null)
    if (els.length) card.marks.add(els)
    card.layout()
    // Old marks came back changed (sticky notes as text, highlighter strokes as marker ones): saved that way.
    if (recs.some(isOldRecord)) this.touchLayer(card)
  }

  /** Bring the canvas in line with the server's board. */
  reconcile(board: Board) {
    const tree = this.app.tree
    const editing = (ui: IUI) => this.dirty.has(ui) || this.inFlight.has(ui) || (this.pointerDown && this.app.editor.list.includes(ui))
    const localFolded = this.localCollapsed()
    const frameIds = new Set<string>()
    for (const f of board.frames) {
      if (this.deletedFrames.has(f.id)) continue
      frameIds.add(f.id)
      let frame = this.frames.get(f.id)
      const serverHasCollapsed = typeof f.collapsed === 'boolean'
      if (!frame) {
        const collapsed = serverHasCollapsed ? !!f.collapsed : localFolded.has(f.id)
        frame = new Frame({ x: f.x, y: f.y, width: f.w, height: f.h, name: f.name, fill: CANVAS.frame, stroke: CANVAS.frameLine, cornerRadius: 12, overflow: 'show', data: { frameId: f.id, expandedW: f.w, expandedH: f.h, collapsed }, editable: true })
        tree.addAt(frame, 0)
        this.frames.set(f.id, frame)
        if (collapsed) this.applyFolderState(frame, true, f.w, f.h)
      } else if (!editing(frame)) {
        const curCollapsed = !!frame.data?.collapsed
        const nextCollapsed = serverHasCollapsed ? !!f.collapsed : curCollapsed
        const curExpW = (typeof frame.data?.expandedW === 'number' ? frame.data.expandedW : frame.width) ?? 0
        const curExpH = (typeof frame.data?.expandedH === 'number' ? frame.data.expandedH : frame.height) ?? 0
        if (differs(frame.x, f.x) || differs(frame.y, f.y) || differs(curExpW, f.w) || differs(curExpH, f.h) || frame.name !== f.name || curCollapsed !== nextCollapsed) {
          frame.set({ x: f.x, y: f.y, name: f.name })
          this.applyFolderState(frame, nextCollapsed, f.w, f.h)
        }
      }
    }
    for (const [id, frame] of this.frames) {
      if (frameIds.has(id) || this.dirty.has(frame)) continue
      for (const child of [...frame.children]) {
        if (child instanceof FolderBadge) {
          child.remove()
          continue
        }
        child.visible = true
        child.dropTo(tree)
      }
      frame.remove()
      this.frames.delete(id)
    }

    // Free shapes load once: this window owns them from then on.
    if (!this.loadedExtra) {
      this.loadedExtra = true
      const recs = (board.extra ?? []) as unknown[]
      const frameAt = new Map(board.frames.map((f) => [`shape:${f.id}`, { x: f.x, y: f.y }]))
      const els = recs.length && isLeaferRecord(recs[0]) ? leaferMarks(recs) : convertRecords(recs, (parent) => parent.startsWith('page:'), (parent) => frameAt.get(parent) ?? null)
      if (els.length) tree.add(els)
      if (recs.some(isOldRecord)) this.touchFree()
    }

    const now = Date.now()
    const stackIds = new Set<string>()
    const stale: string[] = []
    for (const s of board.stacks) {
      const hiddenAt = this.hidden.get(s.id)
      if (hiddenAt && now - hiddenAt < 10000) continue
      this.hidden.delete(s.id)
      stackIds.add(s.id)
      const frame = s.frame ? this.frames.get(s.frame) : undefined
      const parent = frame ?? tree
      const x = frame ? s.x - (frame.x ?? 0) : s.x
      const y = frame ? s.y - (frame.y ?? 0) : s.y
      let card = this.cards.get(s.id)
      if (!card) {
        card = CardElement.make(s, x, y)
        if (parent instanceof Frame && parent.data?.collapsed) card.visible = false
        parent.add(card)
        if (parent instanceof Frame && parent.data?.collapsed) this.refreshFolderBadge(parent)
        this.cards.set(s.id, card)
      } else {
        const changed = card.stack !== s
        if (card.stack.image?.id !== s.image?.id) stale.push(...cardPictureUrls(card.stack, 'full'))
        // An empty card filled in place: its new kind's resize rule.
        if (card.stack.kind !== s.kind) card.editConfig = { lockRatio: !!caps(s.kind).lockRatio }
        card.stack = s
        if (!editing(card)) {
          if (card.parent !== parent) {
            card.dropTo(parent)
            card.visible = !(parent instanceof Frame && parent.data?.collapsed)
            if (parent instanceof Frame && parent.data?.collapsed) this.refreshFolderBadge(parent)
          }
          if (differs(card.x, x) || differs(card.y, y) || differs(card.width, s.w) || differs(card.height, cardH(s))) {
            card.set({ x, y, width: s.w, height: cardH(s) })
            card.layout()
          }
        }
        if (changed) card.refresh()
      }
      // Drawing layers: a card now showing another version, or whose layer was saved elsewhere, gets that layer.
      const image = s.image?.id ?? ''
      if (this.layerDirty.has(card) && card.layer.image && card.layer.image !== image) {
        // Drawn on the old version and not sent yet: save it to that version before swapping.
        const l = this.layerPatch(card)
        this.layerDirty.delete(card)
        if (l) api.patchBoard({ marks: [l] }, false, this.project).catch((e) => this.onError(e.message))
      }
      if (this.layerDirty.has(card) || this.layerInFlight.has(card)) continue
      if (card.layer.image === image && card.layer.stamp === (s.marks?.stamp ?? 0) && (card.layer.image || !image)) continue
      this.loadLayer(card, s)
      this.onMarks()
    }
    for (const [id, card] of this.cards) {
      if (stackIds.has(id)) continue
      stale.push(...cardPictureUrls(card.stack, 'full'))
      card.remove()
      this.cards.delete(id)
    }
    this.evictUnreferenced(stale)
  }
}
