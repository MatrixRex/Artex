/** Boolean groups in a vector card (docs/leafer-migration.md, phase 2 step 4).
 *
 *  A boolean group is a Leafer Group (`data.bool`: unite, subtract, intersect or exclude) holding its operands, bottom
 *  first, and one result path drawn from them (`data.boolResult`, last child, not hittable). Operands stay as they
 *  were (paths, shapes, other boolean groups) but are drawn invisibly: opacity 0 (their own is kept in `data.op0`)
 *  and hit by their whole outline, so they can still be picked once the group is opened (double-click). The result
 *  is worked out again whenever an operand changes, so the group stays live; Flatten turns it into a plain path. The
 *  maths is geometry.booleanAll (Paper.js, with the bench's fixes). The group is drawn with the result's own fill and
 *  stroke, which the style panel edits (the operands' styles don't show). */
import { Group, Path, type IUI } from 'leafer-editor'
import type { History } from '../history'
import * as G from './geometry'
import type { BoolOp } from './geometry'
import { bake, pathString } from './shapes'
import { areasOf, filledArea } from './areas'

export const isBoolGroup = (ui: IUI | null | undefined): ui is Group => !!ui && ui.tag === 'Group' && !!ui.data?.bool
export const boolOp = (g: Group) => g.data!.bool as BoolOp
export const resultOf = (g: Group) => g.children.find((c) => c.data?.boolResult) as Path | undefined
export const operandsOf = (g: Group) => g.children.filter((c) => !c.data?.boolResult)
const isPath = (ui: IUI): ui is Path => ui.tag === 'Path' && !!ui.data?.vector
/** A plain group (structure.ts), a repeat (repeat.ts) and text on a path (textPath.ts); tested here to keep the
 *  imports one way. */
const isPlain = (ui: IUI): ui is Group => ui.tag === 'Group' && !!ui.data?.vector && !ui.data?.bool && !ui.data?.repeat && !ui.data?.textPath
const isRepeatGroup = (ui: IUI): ui is Group => ui.tag === 'Group' && !!ui.data?.repeat
/** A repeat's source (unless it goes along a path: the source and the path are drawn invisibly) and copies (the
 *  copies' group draws them where they are). */
const repeated = (g: Group): IUI[] =>
  g.children.flatMap((c) => (c.data?.repCopies ? (c.children as IUI[]) : c.data?.repGuide || (g.data?.repeat as { kind?: string }).kind === 'path' ? [] : [c]))
/** The items a plain group or a repeat draws (null: neither). */
const drawnItems = (ui: IUI): IUI[] | null => (isRepeatGroup(ui) ? repeated(ui) : isPlain(ui) ? ui.children : null)

/** An item's style: a path's own, a boolean group's result's. A new result starts with the bottom operand's style and
 *  then has its own (the style panel changes the result, not the operands); a flattened group keeps it. */
const STYLE = ['fill', 'stroke', 'strokeWidth', 'strokeAlign', 'strokeCap', 'strokeJoin', 'dashPattern', 'dashOffset', 'windingRule', 'shadow', 'innerShadow', 'filter'] as const
export function styleOf(ui: IUI): Record<string, unknown> {
  if (isRepeatGroup(ui)) {
    const src = ui.children.find((c) => !c.data?.repCopies)
    return src ? styleOf(src) : {}
  }
  if (isPlain(ui)) {
    const first = ui.children.find((c) => !c.mask)
    return first ? styleOf(first) : {}
  }
  const src = isBoolGroup(ui) ? resultOf(ui) : ui
  const out: Record<string, unknown> = {}
  for (const k of STYLE) {
    const v = (src as unknown as Record<string, unknown> | undefined)?.[k]
    if (v !== undefined) out[k] = v
  }
  return out
}

/** An item's outline in its parent's coordinates (a plain group: its items' outlines together). */
function outline(ui: IUI): string {
  if (isBoolGroup(ui)) {
    const r = resultOf(ui)
    return r ? G.transformPath(G.transformPath(pathString(r), r.localTransform), ui.localTransform) : ''
  }
  const kids = drawnItems(ui)
  if (kids) {
    const d = kids.filter((c) => c.visible !== false && !c.mask).map(outline).filter(Boolean).join(' ')
    return d ? G.transformPath(d, ui.localTransform) : ''
  }
  // A path with filled areas (areas.ts) counts as those.
  return isPath(ui) ? G.transformPath(filledArea(ui)?.d ?? pathString(ui), ui.localTransform) : ''
}

const computed = new WeakMap<Group, string>()

/** What a result depends on, cheaply (no parsing): checked every frame while a card is open. */
function inputKey(ui: IUI): string {
  const m = ui.localTransform
  const t = `${m.a},${m.b},${m.c},${m.d},${m.e},${m.f}`
  if (isBoolGroup(ui)) return `${boolOp(ui)}(${operandsOf(ui).map(inputKey).join(';')})${t}`
  const kids = drawnItems(ui)
  if (kids) return `[${kids.map((c) => (c.visible === false || c.mask ? '' : inputKey(c))).join(';')}]${t}`
  return isPath(ui) ? `${pathString(ui)}@${t}@${ui.windingRule ?? ''}@${JSON.stringify(areasOf(ui))}` : ''
}

/** Work the result out again if an operand changed (nested groups first). True when it changed. */
export function refresh(g: Group): boolean {
  let changed = false
  for (const c of operandsOf(g)) if (isBoolGroup(c) || isPlain(c) || isRepeatGroup(c)) changed = refreshIn(c) || changed
  const r = resultOf(g)
  if (!r) return changed
  const key = `${boolOp(g)}(${operandsOf(g).map(inputKey).join(';')})`
  if (computed.get(g) === key) return changed
  computed.set(g, key)
  const shapes = operandsOf(g).map((c) => ({ d: outline(c), evenOdd: (isBoolGroup(c) ? resultOf(c) : c)?.windingRule === 'evenodd' }))
  let d = ''
  try {
    d = G.booleanAll(shapes, boolOp(g))
  } catch {
    /* leave it empty */
  }
  if (pathString(r) === d) return changed
  r.path = d
  return true
}

/** A boolean group, or the boolean groups in a plain group. */
function refreshIn(g: IUI): boolean {
  if (isBoolGroup(g)) return refresh(g)
  let changed = false
  for (const c of g.children ?? []) if (isBoolGroup(c) || isPlain(c) || isRepeatGroup(c)) changed = refreshIn(c) || changed
  return changed
}

/** Every boolean group in a doc (in groups too). (live.ts refreshes repeats and text on paths with them.) */
export function refreshAll(doc: Group) {
  refreshIn(doc)
}

function hide(ui: IUI) {
  ui.set({ data: { ...ui.data, op0: ui.opacity ?? 1 }, opacity: 0, ...(isPath(ui) ? { hitFill: 'all' } : {}) } as never)
}

function show(ui: IUI) {
  const { op0, ...data } = (ui.data ?? {}) as Record<string, unknown>
  ui.set({ data, opacity: (op0 as number | undefined) ?? 1, ...(isPath(ui) ? { hitFill: 'path' } : {}) } as never)
}

/** Settings a group needs on the board (also after loading a doc). */
export function prepareGroup(g: Group) {
  g.set({ editable: true, hitChildren: false, editInner: 'ArtexNone' } as never)
  const r = resultOf(g)
  r?.set({ hittable: false, editable: false } as never)
  for (const c of operandsOf(g)) {
    if (isBoolGroup(c)) prepareGroup(c)
    else c.set({ editable: true, editInner: 'ArtexNone', ...(isPlain(c) || isRepeatGroup(c) || c.data?.textPath ? { hitChildren: false } : {}) } as never)
  }
}

/** Items (siblings) → one live boolean group where the top one was. One undo step. */
export function makeBoolean(items: IUI[], op: BoolOp, history: History): Group | null {
  const parent = items[0]?.parent as Group | undefined
  if (!parent || items.length < 2 || items.some((u) => u.parent !== parent)) return null
  const list = [...items].sort((a, b) => parent.children.indexOf(a) - parent.children.indexOf(b))
  const g = new Group({ data: { vector: 1, bool: op } })
  const r = new Path({ ...styleOf(list[0]), path: '', data: { vector: 1, boolResult: 1 } } as never)
  history.record([g, ...list, r], () => {
    parent.addAt(g, parent.children.indexOf(list[list.length - 1]) + 1)
    for (const u of list) {
      u.dropTo(g)
      hide(u)
    }
    g.add(r)
    prepareGroup(g)
    refresh(g)
  })
  return g
}

export function setOp(g: Group, op: BoolOp, history: History) {
  const r = resultOf(g)
  history.record(r ? [g, r] : [g], () => {
    g.data = { ...g.data, bool: op }
    refresh(g)
  })
}

/** A boolean group → the plain path it draws, in its place. */
export function flattenGroup(g: Group, history: History): Path | null {
  const parent = g.parent as Group | null
  const r = resultOf(g)
  if (!parent || !r) return null
  refresh(g)
  const flat = new Path({
    ...styleOf(g), path: G.transformPath(G.transformPath(pathString(r), r.localTransform), g.localTransform),
    editable: true, editInner: 'ArtexNone', data: { vector: 1 },
  } as never)
  history.record([g, flat], () => {
    parent.addAt(flat, parent.children.indexOf(g))
    g.remove()
  })
  return flat
}

/** An item's outline in its parent's coordinates for flattening (a shape's or a rounded path's corners baked in). */
function flatOutline(u: IUI): string {
  if (isBoolGroup(u)) refresh(u)
  if (isPath(u)) {
    const c = u.clone() as Path
    bake(c)
    return G.transformPath(pathString(c), u.localTransform)
  }
  return outline(u)
}

/** Items' outlines together, in their parent's coordinates (a brush's art: brushes.ts). */
export const itemsOutline = (items: IUI[]) => items.map(flatOutline).filter(Boolean).join(' ')

/** A repeat → one path of its source and copies, styled like the source, in its place. */
export function flattenRepeat(g: Group, history: History): Path | null {
  const parent = g.parent as Group | null
  if (!parent) return null
  const copies = g.children.find((c) => c.data?.repCopies)
  const d = g.children
    .flatMap((c) => (c === copies ? (c.children ?? []).map((k) => G.transformPath(flatOutline(k), c.localTransform)) : repeated(g).includes(c) ? [flatOutline(c)] : []))
    .filter(Boolean)
    .join(' ')
  const flat = new Path({ ...styleOf(g), path: G.transformPath(d, g.localTransform), editable: true, editInner: 'ArtexNone', data: { vector: 1 } } as never)
  history.record([g, flat], () => {
    parent.addAt(flat, parent.children.indexOf(g))
    g.remove()
  })
  return flat
}

/** Several items → one path with all their outlines (no boolean), styled like the bottom one. */
export function flattenItems(items: IUI[], history: History): Path | null {
  const parent = items[0]?.parent as Group | undefined
  if (!parent || items.some((u) => u.parent !== parent)) return null
  const list = [...items].sort((a, b) => parent.children.indexOf(a) - parent.children.indexOf(b))
  if (list.length === 1 && isPath(list[0])) {
    // One shape or rounded path: its corners become part of the outline.
    const p = list[0]
    history.record([p], () => bake(p))
    return p
  }
  const d = list.map(flatOutline).filter(Boolean).join(' ')
  const flat = new Path({ ...styleOf(list[0]), path: d, editable: true, editInner: 'ArtexNone', data: { vector: 1 } } as never)
  history.record([...list, flat], () => {
    parent.addAt(flat, parent.children.indexOf(list[list.length - 1]) + 1)
    for (const u of list) u.remove()
  })
  return flat
}

/** A boolean group → its operands again, where it was. */
export function ungroup(g: Group, history: History): IUI[] {
  const parent = g.parent as Group | null
  if (!parent) return []
  const ops = operandsOf(g)
  const r = resultOf(g)
  history.record([g, ...ops, ...(r ? [r] : [])], () => {
    let at = parent.children.indexOf(g)
    for (const u of ops) {
      u.dropTo(parent, at++)
      show(u)
    }
    g.remove()
  })
  return ops
}
