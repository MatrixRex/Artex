/** Board commands shared by the keyboard and the right-click menu: clipboard (cards copy as images, marks as marks),
 *  duplicate, delete, select all, arrange, align and distribute, pack, copy as PNG, zoom, and frame helpers. Each change is
 *  one undo step and is saved like any other edit. */
import { Frame, UI, type App, type IUI } from 'leafer-editor'
import { create } from 'zustand'
import { api } from '../lib/api'
import { studio } from '../studio/store'
import { copyCardImage } from '../studio/copyImage'
import { dropImageFiles } from '../studio/dropImages'
import { CardElement } from './card'
import { isMark } from './marks'
import { openView } from './openViews'
import { cardOf, type LeaferSync } from './sync'

export type Arrange = 'front' | 'forward' | 'backward' | 'back'
export type Align = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

/** What was just packed: the pack box (PackBox.tsx) is drawn around it and re-packs it when resized. With a frame
 *  (Pack contents), the frame is fitted around the cards after each re-pack. */
export interface PackSet {
  items: IUI[]
  frame: Frame | null
}
/** Which sides of the pack box a handle moves. */
export type PackHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
export const usePackBox = create<{ pack: PackSet | null }>(() => ({ pack: null }))
const endPack = () => usePackBox.getState().pack && usePackBox.setState({ pack: null })

/** Marks copied on this board (Ctrl+C or the menu): pasted back while nothing newer was copied. */
let markClipboard: { json: object[]; card: string | null; at: number } | null = null
addEventListener('blur', () => (markClipboard = null))

/** Marks were copied here after the last card copy. */
export const hasMarkClipboard = () => !!markClipboard && markClipboard.at > (studio.get().copied?.at ?? 0)
/** Marks were copied here after `at` (a vector card's copied items are older). */
export const hasMarkClipboardSince = (at: number) => !!markClipboard && markClipboard.at > at

export function boardActions(app: App, sync: LeaferSync) {
  const selection = () => [...app.editor.list]
  const zoomTo = (target: IUI[] | 'fit') => app.tree.zoom(target, { padding: 60 }, false, 0.25 as never)

  /** Move an element by a page-space delta (marks on a card live in its scaled layer). */
  const movePage = (ui: IUI, dx: number, dy: number) => {
    const k = Math.abs((ui.parent?.worldTransform.scaleX ?? 1) / (app.tree.zoomLayer.scaleX || 1)) || 1
    ui.set({ x: (ui.x ?? 0) + dx / k, y: (ui.y ?? 0) + dy / k })
  }

  /** Move elements into a packed block (no undo step of its own): `width` wide at most (default near-square), its
   *  top-left at `at` (default: where the elements' top-left is now). */
  const packMove = (list: IUI[], width?: number, at?: { x: number; y: number }) => {
    const boxes = list.map((u) => u.getBounds('box', 'page'))
    const left = at?.x ?? Math.min(...boxes.map((b) => b.x))
    const top = at?.y ?? Math.min(...boxes.map((b) => b.y))
    const { spots } = packBoxes(sizes(boxes), width === undefined ? undefined : width + PACK_GAP)
    list.forEach((u, i) => movePage(u, left + spots[i].x - boxes[i].x, top + spots[i].y - boxes[i].y))
  }

  /** Shrink or grow a frame to its cards, with a margin; the cards keep their page position. */
  const fitFrameNow = (frame: Frame) => {
    const kids = frame.children
    const boxes = kids.map((c) => c.getBounds('box', 'page'))
    const pad = 40
    const x = Math.min(...boxes.map((b) => b.x)) - pad
    const y = Math.min(...boxes.map((b) => b.y)) - pad
    const w = Math.max(...boxes.map((b) => b.x + b.width)) + pad - x
    const h = Math.max(...boxes.map((b) => b.y + b.height)) + pad - y
    const dx = (frame.x ?? 0) - x
    const dy = (frame.y ?? 0) - y
    frame.set({ x, y, width: w, height: h })
    for (const c of kids) c.set({ x: (c.x ?? 0) + dx, y: (c.y ?? 0) + dy })
  }

  const pasteMarks =(json: object[], parent: IUI) => {
    const made = json.map((j) => UI.one({ ...(j as object), id: undefined } as never))
    for (const m of made) m.set({ x: (m.x ?? 0) + 16, y: (m.y ?? 0) + 16 })
    const add = parent as unknown as { add(u: IUI): void }
    sync.history.record(made, () => made.forEach((m) => add.add(m)))
    made.forEach((m) => sync.touch(m))
    app.editor.select(made)
  }

  const a = {
    undo: () => {
      endPack()
      sync.history.undo()
    },
    redo: () => {
      endPack()
      sync.history.redo()
    },

    /** Cards: one card's image goes to the system clipboard (several: remembered for prompts); marks: kept here. */
    copy() {
      const list = selection()
      const marks = list.filter(isMark)
      if (marks.length && marks.length === list.length) {
        markClipboard = { json: marks.map((m) => m.toJSON()), card: cardOf(marks[0])?.stack.id ?? null, at: Date.now() }
        return
      }
      const cards = list.filter((u): u is CardElement => u instanceof CardElement)
      if (cards.length === 1 && cards[0].stack.image) void copyCardImage(cards[0].stack)
      else if (cards.length) studio.set({ copied: { ids: cards.map((c) => c.stack.id), at: Date.now() } })
    },
    cut() {
      a.copy()
      sync.deleteSelection()
    },
    /** Marks copied here, else images on the system clipboard (new cards at `at`, or a branch of the copied card). */
    async paste(at?: { x: number; y: number }) {
      if (hasMarkClipboard()) {
        const clip = markClipboard!
        const card = clip.card ? sync.cards.get(clip.card) : null
        return pasteMarks(clip.json, card ? card.marks : app.tree)
      }
      try {
        const items = await navigator.clipboard.read()
        const files: File[] = []
        for (const item of items) {
          const type = item.types.find((t) => t.startsWith('image/'))
          if (type) files.push(new File([await item.getType(type)], 'pasted.png', { type }))
        }
        if (!files.length) return
        const { width, height } = app.tree.canvas.bounds
        void dropImageFiles(files, at ?? app.tree.getPagePoint({ x: width / 2, y: height / 2 }))
      } catch (e) {
        studio.set({ error: `Could not read the clipboard: ${(e as Error).message}` })
      }
    },
    /** Marks are copied in place (offset), cards branched (a new card from the current version). */
    duplicate() {
      const list = selection()
      for (const c of list) if (c instanceof CardElement && c.stack.image) api.branch(c.stack.id, c.stack.image.id).catch((err) => studio.set({ error: err.message }))
      const marks = list.filter(isMark)
      if (marks.length) pasteMarks(marks.map((m) => m.toJSON()), (marks[0].parent as IUI) ?? app.tree)
    },
    remove: () => app.editor.list.length && sync.deleteSelection(),
    selectAll: () => app.editor.select(app.tree.children.filter((u) => u instanceof CardElement || u instanceof Frame || isMark(u))),

    /** Order among siblings (marks: saved with their layer; cards and frames: this window). */
    arrange(kind: Arrange) {
      const list = selection().filter((u) => u.parent)
      sync.history.record(list, () => {
        const ordered = [...list].sort((x, y) => x.parent!.children.indexOf(x) - y.parent!.children.indexOf(y))
        const seq = kind === 'front' || kind === 'forward' ? [...ordered].reverse() : ordered
        for (const u of seq) {
          const p = u.parent as unknown as { children: IUI[]; addAt(u: IUI, i: number): void }
          const i = p.children.indexOf(u)
          const to = kind === 'front' ? p.children.length - 1 : kind === 'back' ? 0 : kind === 'forward' ? Math.min(p.children.length - 1, i + 1) : Math.max(0, i - 1)
          if (to === i) continue
          u.remove()
          p.addAt(u, to)
        }
      })
      list.forEach((u) => sync.touch(u))
    },

    align(kind: Align) {
      const list = selection()
      if (list.length < 2) return
      const boxes = list.map((u) => u.getBounds('box', 'page'))
      const left = Math.min(...boxes.map((b) => b.x))
      const right = Math.max(...boxes.map((b) => b.x + b.width))
      const top = Math.min(...boxes.map((b) => b.y))
      const bottom = Math.max(...boxes.map((b) => b.y + b.height))
      sync.history.record(list, () =>
        list.forEach((u, i) => {
          const b = boxes[i]
          const dx = kind === 'left' ? left - b.x : kind === 'right' ? right - (b.x + b.width) : kind === 'center' ? (left + right) / 2 - (b.x + b.width / 2) : 0
          const dy = kind === 'top' ? top - b.y : kind === 'bottom' ? bottom - (b.y + b.height) : kind === 'middle' ? (top + bottom) / 2 - (b.y + b.height / 2) : 0
          movePage(u, dx, dy)
        }),
      )
      list.forEach((u) => sync.touch(u))
    },

    /** Even gaps between the selection, left to right or top to bottom. */
    distribute(axis: 'h' | 'v') {
      const list = selection()
      if (list.length < 3) return
      const items = list.map((u) => ({ u, b: u.getBounds('box', 'page') })).sort((p, q) => (axis === 'h' ? p.b.x - q.b.x : p.b.y - q.b.y))
      const size = (b: { width: number; height: number }) => (axis === 'h' ? b.width : b.height)
      const start = axis === 'h' ? items[0].b.x : items[0].b.y
      const last = items[items.length - 1].b
      const end = axis === 'h' ? last.x + last.width : last.y + last.height
      const gap = (end - start - items.reduce((n, it) => n + size(it.b), 0)) / (items.length - 1)
      sync.history.record(list, () => {
        let pos = start
        for (const { u, b } of items) {
          const now = axis === 'h' ? b.x : b.y
          movePage(u, axis === 'h' ? pos - now : 0, axis === 'v' ? pos - now : 0)
          pos += size(b) + gap
        }
      })
      list.forEach((u) => sync.touch(u))
    },

    /** Pack the selection tightly (as tldraw's Pack): biggest first, into a block as square as it can be with even gaps, kept at
     *  the selection's top-left. Anything inside another selected element (a card in a selected frame) moves with it. */
    pack() {
      const list = selection()
      const top = list.filter((u) => !list.some((o) => o !== u && hasAncestor(u, o)))
      if (top.length < 2) return
      sync.history.record(list, () => packMove(top))
      list.forEach((u) => sync.touch(u))
      app.editor.cancel()
      usePackBox.setState({ pack: { items: top, frame: null } })
    },
    /** Pack a frame's cards, then fit the frame around them. */
    packFrame(frame: Frame) {
      const kids = [...frame.children]
      if (!kids.length) return
      sync.history.record([frame, ...kids], () => {
        packMove(kids)
        fitFrameNow(frame)
      })
      kids.forEach((u) => sync.touch(u))
      sync.touch(frame)
      app.editor.cancel()
      usePackBox.setState({ pack: { items: kids, frame } })
    },
    /** Re-pack to fit a box (page space) the pack box was dragged to. A side handle sets the width; the top or bottom
     *  handle the height (the narrowest block that fits it); a corner the width. The block keeps to the sides that did
     *  not move. Part of the pack box's gesture, not an undo step of its own. */
    repack(set: PackSet, box: { x: number; y: number; w: number; h: number }, handle: PackHandle) {
      const items = set.items.filter((u) => u.parent)
      if (!items.length) return
      const s = sizes(items.map((u) => u.getBounds('box', 'page')))
      const height = (w: number) => packBoxes(s, w + PACK_GAP).h - PACK_GAP
      let width = box.w
      if (handle === 'n' || handle === 's') {
        // The narrowest width whose block fits the height (heights are not monotonic in width, so scan).
        const lo = Math.max(...s.map((b) => b.w)) - PACK_GAP
        const hi = s.reduce((n, b) => n + b.w, 0) - PACK_GAP
        width = hi
        for (let i = 0; i <= 200; i++) {
          const w = lo + ((hi - lo) * i) / 200
          if (height(w) <= box.h) {
            width = w
            break
          }
        }
      }
      const { w: bw, h: bh } = packBoxes(s, width + PACK_GAP)
      const x = handle.includes('w') ? box.x + box.w - (bw - PACK_GAP) : box.x
      const y = handle.includes('n') ? box.y + box.h - (bh - PACK_GAP) : box.y
      packMove(items, width, { x, y })
      if (set.frame) fitFrameNow(set.frame)
    },
    /** Move what was packed (with a frame: the frame) by a page-space delta. Part of the pack box's gesture. */
    movePacked(set: PackSet, dx: number, dy: number) {
      for (const u of set.frame ? [set.frame] : set.items) movePage(u, dx, dy)
    },
    endPack,

    /** One selected element as a PNG on the clipboard (a card: its image, as Ctrl+C). */
    async copyPng() {
      const list = selection()
      if (list.length !== 1) return
      const u = list[0]
      if (u instanceof CardElement && u.stack.image) return void copyCardImage(u.stack)
      const item = new ClipboardItem({
        'image/png': u.export('png', { blob: true, pixelRatio: 2 }).then((r) => r.data as Blob),
      })
      await navigator.clipboard.write([item]).catch((e) => studio.set({ error: `Could not copy the image: ${(e as Error).message}` }))
    },

    /** F: the card open in an edit mode (its marks or layers being selected do not count), else the selection, else fit. */
    zoomToSelection() {
      const open = openView()
      const card = open && sync.cards.get(open.card)
      zoomTo(card ? [card] : app.editor.list.length ? [...app.editor.list] : 'fit')
    },
    zoomToFit: () => zoomTo('fit'),
    /** Zoom by a factor about the middle of the view (Ctrl+= / Ctrl+-, Shift+0 for 100 %). */
    zoomBy(k: number) {
      const l = app.tree.zoomLayer
      const s = l.scaleX ?? 1
      const z = Math.min(8, Math.max(0.05, s * k))
      const { width: w, height: h } = app.tree.canvas.bounds
      const px = (w / 2 - (l.x ?? 0)) / s
      const py = (h / 2 - (l.y ?? 0)) / s
      l.set({ scaleX: z, scaleY: z, x: w / 2 - px * z, y: h / 2 - py * z })
    },

    /** Shrink or grow a frame to its cards, with a margin. */
    fitFrame(frame: Frame) {
      if (!frame.children.length) return
      sync.history.record([frame, ...frame.children], () => fitFrameNow(frame))
      sync.touch(frame)
    },
    /** Remove a frame; its cards stay where they are. */
    removeFrame(frame: Frame) {
      app.editor.select(frame)
      sync.deleteSelection()
    },
  }
  return a
}

export type BoardActions = ReturnType<typeof boardActions>

/** Page-space gap between packed elements. */
const PACK_GAP = 24

const hasAncestor = (u: IUI, of: IUI) => {
  for (let p = u.parent; p; p = p.parent) if (p === of) return true
  return false
}

const sizes = (boxes: { width: number; height: number }[]) => boxes.map((b) => ({ w: b.width + PACK_GAP, h: b.height + PACK_GAP }))

type Packed = { spots: { x: number; y: number }[]; w: number; h: number }

/** Positions for boxes packed into a block `maxWidth` wide at most, in the input order, and the size of the block.
 *  Without `maxWidth` the block is as square as it can be: widths from the widest box to one row are tried and the one
 *  with the smallest longer side wins (then the closest to square, then the smallest). */
export function packBoxes(boxes: { w: number; h: number }[], maxWidth?: number): Packed {
  if (maxWidth !== undefined || boxes.length < 2) return packInto(boxes, maxWidth ?? 0)
  const min = Math.max(...boxes.map((b) => b.w))
  const max = boxes.reduce((n, b) => n + b.w, 0)
  const area = boxes.reduce((n, b) => n + b.w * b.h, 0)
  const widths = new Set([Math.ceil(Math.sqrt(area)), Math.ceil(Math.sqrt(area / 0.95))])
  for (let i = 0; i <= 48; i++) widths.add(Math.round(min * (max / min) ** (i / 48)))
  let best: Packed | null = null
  const score = (p: Packed) => [Math.max(p.w, p.h), Math.abs(p.w - p.h), p.w * p.h]
  for (const w of widths) {
    const p = packInto(boxes, Math.min(max, Math.max(min, w)))
    if (!best) best = p
    else {
      const [a, b] = [score(p), score(best)]
      if (a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])))) best = p
    }
  }
  return best!
}

/** The potpack approach: tallest first, each into the last free space it fits, splitting what is left, in a block
 *  `maxWidth` wide (at least the widest box). */
function packInto(boxes: { w: number; h: number }[], maxWidth: number): Packed {
  const width = Math.max(maxWidth, ...boxes.map((b) => b.w))
  const spaces = [{ x: 0, y: 0, w: width, h: Infinity }]
  const out: { x: number; y: number }[] = new Array(boxes.length)
  const order = boxes.map((b, i) => ({ ...b, i })).sort((p, q) => q.h - p.h || q.w - p.w)
  for (const b of order) {
    for (let s = spaces.length - 1; s >= 0; s--) {
      const sp = spaces[s]
      if (b.w > sp.w || b.h > sp.h) continue
      out[b.i] = { x: sp.x, y: sp.y }
      if (b.w === sp.w && b.h === sp.h) {
        const last = spaces.pop()!
        if (s < spaces.length) spaces[s] = last
      } else if (b.h === sp.h) {
        sp.x += b.w
        sp.w -= b.w
      } else if (b.w === sp.w) {
        sp.y += b.h
        sp.h -= b.h
      } else {
        spaces.push({ x: sp.x + b.w, y: sp.y, w: sp.w - b.w, h: b.h })
        sp.y += b.h
        sp.h -= b.h
      }
      break
    }
  }
  return { spots: out, w: Math.max(0, ...boxes.map((b, i) => out[i].x + b.w)), h: Math.max(0, ...boxes.map((b, i) => out[i].y + b.h)) }
}
