/** Structure of a vector card's doc (docs/leafer-migration.md, phase 2 step 7): plain groups, masks, align and
 *  distribute, the layers list's names and order.
 *
 *  A plain group is a Leafer Group with `data.vector` (and no `data.bool`); like a boolean group it is picked whole
 *  until it is opened (double-click). A mask is Leafer's own: a child with `mask` set hides what is above it in its
 *  group, by its outline (`'path'`), its alpha (`true`) or its brightness (`'grayscale'`), and isn't drawn itself. Use as
 *  mask groups the selection with the bottom item as the mask, as Figma does. */
import { Group, type IUI } from 'leafer-editor'
import type { History } from '../history'
import { isBoolGroup, operandsOf, resultOf } from './booleans'
import { docSize } from './doc'
import { shapeOf } from './shapes'
import { drawnOf, guideOf as repeatGuide, isRepeat, sourceOf, useItemBox } from './repeat'
import { glyphsOf, guideOf, isTextPath, specOf as textSpecOf } from './textPath'

export const isPlainGroup = (ui: IUI | null | undefined): ui is Group => !!ui && ui.tag === 'Group' && !!ui.data?.vector && !ui.data?.bool && !ui.data?.repeat && !ui.data?.textPath
/** A group a click picks whole until it is opened: a plain group, a boolean group, a repeat or text on a path. */
export const isGroupItem = (ui: IUI | null | undefined): ui is Group => isBoolGroup(ui) || isPlainGroup(ui) || isRepeat(ui) || isTextPath(ui)
/** A group whose children are its own (moving items into or out of it is not allowed). */
const owned = (ui: IUI | null | undefined) => isBoolGroup(ui) || isRepeat(ui) || isTextPath(ui)

export type MaskType = 'alpha' | 'path' | 'grayscale'
export const MASK_TYPES: { v: MaskType; label: string; title: string }[] = [
  { v: 'alpha', label: 'Alpha', title: 'Shows what is above where the mask is opaque' },
  { v: 'path', label: 'Vector', title: 'Clips what is above to the mask’s outline' },
  { v: 'grayscale', label: 'Luminance', title: 'Shows what is above where the mask is bright' },
]
export function maskOf(ui: IUI): MaskType | null {
  const m = ui.mask as unknown
  if (!m) return null
  return m === 'path' || m === 'clipping-path' ? 'path' : m === 'grayscale' ? 'grayscale' : 'alpha'
}
const maskValue = (t: MaskType) => (t === 'alpha' ? true : t)

/** Board settings of a plain group (also after loading a doc). */
export function preparePlain(g: Group) {
  g.set({ editable: true, hitChildren: false, editInner: 'ArtexNone' } as never)
}

const ordered = (items: IUI[]) => {
  const parent = items[0]?.parent as Group | undefined
  if (!parent || items.some((u) => u.parent !== parent)) return null
  return { parent, list: [...items].sort((a, b) => parent.children.indexOf(a) - parent.children.indexOf(b)) }
}

/** Items (siblings) → a plain group where the top one was. One undo step. */
export function makeGroup(items: IUI[], history: History, mask?: MaskType): Group | null {
  const o = ordered(items)
  if (!o) return null
  const g = new Group({ data: { vector: 1 } })
  history.record([g, ...o.list], () => {
    o.parent.addAt(g, o.parent.children.indexOf(o.list[o.list.length - 1]) + 1)
    for (const u of o.list) u.dropTo(g)
    if (mask) o.list[0].mask = maskValue(mask) as never
    preparePlain(g)
  })
  return g
}

/** A plain group → its children where it was (their masks end: at the top level they would hide everything above). */
export function ungroupPlain(g: Group, history: History): IUI[] {
  const parent = g.parent as Group | null
  if (!parent) return []
  const kids = [...g.children]
  history.record([g, ...kids], () => {
    let at = parent.children.indexOf(g)
    for (const u of kids) {
      u.dropTo(parent, at++)
      if (u.mask) u.mask = undefined as never
    }
    g.remove()
  })
  return kids
}

/** Use as mask: one item inside a group becomes (or stops being) a mask there; several are grouped with the bottom one
 *  as the mask. */
export function useAsMask(items: IUI[], history: History, type: MaskType = 'alpha'): IUI | null {
  if (items.length === 1 && isPlainGroup(items[0].parent)) {
    const u = items[0]
    history.record([u], () => (u.mask = (maskOf(u) ? undefined : maskValue(type)) as never))
    return u
  }
  if (items.length < 2) return null
  return makeGroup(items, history, type)
}

export function setMaskType(items: IUI[], type: MaskType, history: History) {
  history.record(items, () => items.forEach((u) => (u.mask = maskValue(type) as never)))
}

// -- boxes, align and distribute --------------------------------------------------------------------------------------

export type Box = { x: number; y: number; width: number; height: number }

/** An item's box in the doc: a boolean group's result, a group's children (its mask's, when it has one). */
export function itemBox(u: IUI, doc: Group): Box | null {
  if (isBoolGroup(u)) {
    const r = resultOf(u)
    return r ? r.getBounds('box', doc) : null
  }
  if (isPlainGroup(u)) {
    const mask = u.children.find((c) => maskOf(c))
    const boxes = (mask ? [mask] : u.children).map((c) => itemBox(c, doc)).filter((b): b is Box => !!b)
    return boxes.length ? union(boxes) : null
  }
  if (isRepeat(u)) {
    const boxes = drawnOf(u).map((c) => itemBox(c, doc)).filter((b): b is Box => !!b)
    return boxes.length ? union(boxes) : null
  }
  if (isTextPath(u)) {
    const g = glyphsOf(u)
    const b = g?.children.length ? g.getBounds('box', doc) : guideOf(u)?.getBounds('box', doc)
    return b && Number.isFinite(b.x) ? b : null
  }
  const b = u.getBounds('box', doc)
  return Number.isFinite(b.x) ? b : null
}

export function union(bs: Box[]): Box {
  const x = Math.min(...bs.map((b) => b.x))
  const y = Math.min(...bs.map((b) => b.y))
  return { x, y, width: Math.max(...bs.map((b) => b.x + b.width)) - x, height: Math.max(...bs.map((b) => b.y + b.height)) - y }
}

/** Move an item by a distance in doc units (its parent may be scaled or turned). */
export function moveBy(u: IUI, dx: number, dy: number, doc: Group) {
  if (!dx && !dy) return
  const parent = u.parent
  if (!parent) return
  const a = parent.getInnerPoint(doc.getWorldPoint({ x: 0, y: 0 }))
  const b = parent.getInnerPoint(doc.getWorldPoint({ x: dx, y: dy }))
  u.set({ x: (u.x ?? 0) + b.x - a.x, y: (u.y ?? 0) + b.y - a.y })
}

export type Align = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'

/** Line items up with each other (one item: with the artboard). One undo step. */
export function align(items: IUI[], how: Align, doc: Group, history: History) {
  const boxes = items.map((u) => itemBox(u, doc))
  const ok = boxes.filter((b): b is Box => !!b)
  if (!ok.length) return
  const { w, h } = docSize(doc)
  const to = items.length === 1 ? { x: 0, y: 0, width: w, height: h } : union(ok)
  history.record(items, () =>
    items.forEach((u, i) => {
      const b = boxes[i]
      if (!b) return
      const dx = how === 'left' ? to.x - b.x : how === 'right' ? to.x + to.width - b.x - b.width : how === 'hcenter' ? to.x + to.width / 2 - b.x - b.width / 2 : 0
      const dy = how === 'top' ? to.y - b.y : how === 'bottom' ? to.y + to.height - b.y - b.height : how === 'vcenter' ? to.y + to.height / 2 - b.y - b.height / 2 : 0
      moveBy(u, dx, dy, doc)
    }),
  )
}

/** Equal gaps between three or more items, across or down, the outer two staying put. One undo step. */
export function distribute(items: IUI[], axis: 'x' | 'y', doc: Group, history: History) {
  const list = items.map((u) => ({ u, b: itemBox(u, doc) })).filter((e): e is { u: IUI; b: Box } => !!e.b)
  if (list.length < 3) return
  const size = axis === 'x' ? 'width' : 'height'
  list.sort((a, b) => a.b[axis] - b.b[axis])
  const first = list[0].b
  const last = list[list.length - 1].b
  const total = last[axis] + last[size] - first[axis]
  const gap = (total - list.reduce((s, e) => s + e.b[size], 0)) / (list.length - 1)
  history.record(
    list.map((e) => e.u),
    () => {
      let at = first[axis]
      for (const e of list) {
        const d = at - e.b[axis]
        moveBy(e.u, axis === 'x' ? d : 0, axis === 'y' ? d : 0, doc)
        at += e.b[size] + gap
      }
    },
  )
}

// -- layers -----------------------------------------------------------------------------------------------------------

const SHAPE_NAMES: Record<string, string> = { rect: 'Rectangle', ellipse: 'Ellipse', polygon: 'Polygon', star: 'Star', line: 'Line' }

/** What an item is, as its name starts ("Rectangle", "Path", "Boolean"…); null for text on a path, which is named
 *  after its text. */
export function kindName(u: IUI): string | null {
  if (isTextPath(u)) return null
  if (isRepeat(u)) return 'Repeat'
  if (isBoolGroup(u)) return 'Boolean'
  if (isPlainGroup(u)) return u.children.some((c) => maskOf(c)) ? 'Mask group' : 'Group'
  const s = shapeOf(u)
  if (s) return (u.endArrow && u.endArrow !== 'none' && s.kind === 'line' ? 'Arrow' : SHAPE_NAMES[s.kind]) ?? 'Shape'
  return 'Path'
}

/** Every item of a doc (at any depth, as the layers list has them), bottom first. */
export function docItems(doc: Group): IUI[] {
  const out: IUI[] = []
  const walk = (u: IUI) => {
    out.push(u)
    for (const c of [...layerChildren(u)].reverse()) walk(c)
  }
  for (const c of doc.children) if (c.data?.vector && !c.data?.boolResult) walk(c)
  return out
}

const numbered = /^(.*) (\d+)$/

/** The names the layers list shows: an item's own, or (unnamed) its kind and a number, counting up through the doc
 *  from the bottom and skipping the numbers named items of that kind have ("Rectangle 3", "Path 12"); text on a path is
 *  'Text "…"'. Works out names for docs saved before items had them, without changing the doc. */
export function layerNames(doc: Group): Map<IUI, string> {
  const items = docItems(doc)
  const used = new Map<string, Set<number>>()
  for (const u of items) {
    const m = u.name ? numbered.exec(u.name) : null
    if (m) (used.get(m[1]) ?? used.set(m[1], new Set()).get(m[1])!).add(Number(m[2]))
  }
  const next = new Map<string, number>()
  const names = new Map<IUI, string>()
  for (const u of items) {
    if (u.name) {
      names.set(u, u.name)
      continue
    }
    const kind = kindName(u)
    if (!kind) {
      const t = textSpecOf(u as Group).text.trim()
      names.set(u, t ? `Text "${t.length > 24 ? `${t.slice(0, 24)}…` : t}"` : 'Text on path')
      continue
    }
    let n = next.get(kind) ?? 1
    while (used.get(kind)?.has(n)) n++
    next.set(kind, n + 1)
    names.set(u, `${kind} ${n}`)
  }
  return names
}

/** A name for a new item of this kind in the doc: one past the highest number its kind has there. */
export function newName(u: IUI, doc: Group, names = layerNames(doc)): string | null {
  const kind = kindName(u)
  if (!kind) return null
  let n = 0
  for (const [k, name] of names) {
    if (k === u) continue
    const m = numbered.exec(name)
    if (m && m[1] === kind) n = Math.max(n, Number(m[2]))
  }
  return `${kind} ${n + 1}`
}

/** An item's name in the layers list (see layerNames; pass the doc's names when listing many). */
export function labelOf(u: IUI, names?: Map<IUI, string>): string {
  if (u.name) return u.name
  const found = names?.get(u)
  if (found) return found
  let doc: IUI | null | undefined = u.parent
  while (doc && !doc.data?.vectorDoc) doc = doc.parent
  return (doc && layerNames(doc as Group).get(u)) ?? kindName(u) ?? 'Text on path'
}

/** What a layers row lists under an item: a group's children, a boolean group's operands (top first). */
export function layerChildren(u: IUI): IUI[] {
  if (isBoolGroup(u)) return [...operandsOf(u)].reverse()
  if (isRepeat(u)) return [repeatGuide(u), sourceOf(u)].filter((c): c is IUI => !!c)
  if (isTextPath(u)) return guideOf(u) ? [guideOf(u)!] : []
  if (isPlainGroup(u)) return [...u.children].reverse()
  return []
}

/** Put an item into a group (or the doc) at a place among its children, keeping where it is on the artboard. One undo
 *  step. Not into itself, and not into or out of a boolean group (its operands stay its own). */
export function moveLayer(u: IUI, parent: Group, index: number, history: History): boolean {
  for (let p: IUI | null | undefined = parent; p; p = p.parent) if (p === u) return false
  if (owned(parent) || owned(u.parent)) {
    // Only within its own boolean group, and never in a repeat or text on a path (they hold one item).
    if (parent !== u.parent || !isBoolGroup(parent)) return false
  }
  const old = u.parent as Group | null
  if (!old) return false
  // The index counts children without `u`.
  let at = index
  if (old === parent && parent.children.indexOf(u) < index) at--
  if (old === parent && parent.children.indexOf(u) === at) return false
  if (isBoolGroup(parent)) at = Math.min(at, parent.children.length - 2) // the result stays last
  history.record([u], () => u.dropTo(parent, Math.max(0, at)))
  return true
}

// A repeat places its copies from the source's item box.
useItemBox((u, g) => itemBox(u, g as Group))
