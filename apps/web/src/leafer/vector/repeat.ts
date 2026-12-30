/** Repeats in a vector card (docs/leafer-migration.md, phase 2 steps 8 and 11): an item drawn again and again in a
 *  line, round a centre or along a path, live like a boolean group.
 *
 *  A repeat is a Leafer Group (`data.repeat`) holding its source item (any path or group, first child) and a group of
 *  copies (`data.repCopies`, last child): clones of the source, each moved (linear: along a direction by the item's
 *  size plus a gap) or turned (radial: about a centre a radius below the item, round a sweep). The copies are made
 *  again whenever the source or the settings change, checked after every frame. Picked whole until opened
 *  (double-click), then the source can be edited (a click on a copy picks it); Flatten makes one path of them all,
 *  Ungroup the separate items.
 *
 *  Along a path, the repeat also holds the path the copies follow (`data.repGuide`, after the source), and the source
 *  is drawn invisibly, as the path is (like boolean operands: both are picked and edited once the repeat is opened).
 *  Every copy stands with its centre on the path, turned with it or not, spread evenly from end to end (round a closed
 *  path) or the item's width plus a gap apart, from an offset along it and shifted off it. */
import { Group, type IUI, type Path } from 'leafer-editor'
import type { History } from '../history'
import * as G from './geometry'
import { pathString } from './shapes'

export interface RepeatSpec {
  kind: 'linear' | 'radial' | 'path'
  /** How many in all (the source included; along a path, the copies). */
  count: number
  /** Linear: the gap between neighbours, and the direction (degrees, 0 to the right, 90 down). Along a path (unless
   *  fitted): the gap between neighbours. */
  gap: number
  angle: number
  /** Radial: the distance from the item's centre to the centre it turns round (which is under it), and how far round
   *  the copies go (360: evenly all the way). */
  radius: number
  sweep: number
  /** Radial and along a path: whether the copies turn as they go round (or only move). */
  rotate: boolean
  /** Along a path: spread evenly from end to end (or the gap apart), where the first stands (0-1 of the path's
   *  length), and how far they stand off the path (to its left, y down). */
  fit: boolean
  offset: number
  shift: number
}

const COMMON = { gap: 20, angle: 0, radius: 100, sweep: 360, rotate: true, fit: true, offset: 0, shift: 0 }
export const REPEAT_DEFAULTS: Record<RepeatSpec['kind'], RepeatSpec> = {
  linear: { ...COMMON, kind: 'linear', count: 4 },
  radial: { ...COMMON, kind: 'radial', count: 8 },
  path: { ...COMMON, kind: 'path', count: 8, gap: 10 },
}

export const isRepeat = (ui: IUI | null | undefined): ui is Group => !!ui && ui.tag === 'Group' && !!ui.data?.repeat
export const specOf = (g: Group): RepeatSpec => ({ ...REPEAT_DEFAULTS[(g.data!.repeat as RepeatSpec).kind ?? 'linear'], ...(g.data!.repeat as RepeatSpec) })
export const copiesOf = (g: Group) => g.children.find((c) => c.data?.repCopies) as Group | undefined
export const sourceOf = (g: Group) => g.children.find((c) => !c.data?.repCopies && !c.data?.repGuide)
/** The path a repeat along a path follows. */
export const guideOf = (g: Group) => g.children.find((c) => c.data?.repGuide) as Path | undefined
export const isAlongPath = (g: Group) => specOf(g).kind === 'path'
/** What a repeat draws, in its coordinates (the copies inside their group): its source, unless it goes along a path,
 *  and the copies. */
export const drawnOf = (g: Group): IUI[] => [...(isAlongPath(g) ? [] : [sourceOf(g)].filter((u): u is IUI => !!u)), ...(copiesOf(g)?.children ?? [])]
/** Inside a repeat's copies (drawn, not edited). */
export const isCopy = (u: IUI) => {
  for (let k: IUI | null | undefined = u; k; k = k.parent) if (k.data?.repCopies) return true
  return false
}

/** The matrices that place copy 1, 2, … (in the repeat's coordinates), from the source's box there (along a path:
 *  every copy, on `guide`, the path in the repeat's coordinates). */
export function placements(spec: RepeatSpec, box: G.Rect, guide = ''): G.Matrix[] {
  const out: G.Matrix[] = []
  const n = Math.max(1, Math.min(500, Math.round(spec.count)))
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  if (spec.kind === 'path') {
    const L = G.pathLength(guide)
    if (!(L > 0)) return out
    const closed = G.parse(guide).every((c) => c.closed)
    const start = spec.offset * L
    const step = spec.fit ? (closed ? L / n : n > 1 ? (L - start) / (n - 1) : 0) : Math.max(1e-3, box.width + spec.gap)
    const at: number[] = []
    for (let i = 0; i < n; i++) at.push(start + step * i)
    for (const f of G.framesAlong(guide, at)) {
      if (!f) continue
      const a = spec.rotate ? f.angle : 0
      const cos = Math.cos(a)
      const sin = Math.sin(a)
      // Shifted to the left of the path's direction, (sin, -cos) of its angle (y down).
      const px = f.x + Math.sin(f.angle) * spec.shift
      const py = f.y - Math.cos(f.angle) * spec.shift
      out.push({ a: cos, b: sin, c: -sin, d: cos, e: px - (cos * cx - sin * cy), f: py - (sin * cx + cos * cy) })
    }
    return out
  }
  if (spec.kind === 'linear') {
    const a = (spec.angle * Math.PI) / 180
    const dx = Math.cos(a)
    const dy = Math.sin(a)
    // The item's length that way, plus the gap.
    const step = Math.abs(dx) * box.width + Math.abs(dy) * box.height + spec.gap
    for (let i = 1; i < n; i++) out.push({ a: 1, b: 0, c: 0, d: 1, e: dx * step * i, f: dy * step * i })
    return out
  }
  const ox = cx
  const oy = cy + spec.radius
  const full = Math.abs(Math.abs(spec.sweep) - 360) < 1e-9
  const step = ((full ? spec.sweep / n : spec.sweep / Math.max(1, n - 1)) * Math.PI) / 180
  for (let i = 1; i < n; i++) {
    const t = step * i
    const cos = Math.cos(t)
    const sin = Math.sin(t)
    // The item's centre goes round (ox, oy); turned with it, or only moved.
    const px = ox + (cx - ox) * cos - (cy - oy) * sin
    const py = oy + (cx - ox) * sin + (cy - oy) * cos
    if (spec.rotate) out.push({ a: cos, b: sin, c: -sin, d: cos, e: px - (cos * cx - sin * cy), f: py - (sin * cx + cos * cy) })
    else out.push({ a: 1, b: 0, c: 0, d: 1, e: px - cx, f: py - cy })
  }
  return out
}

/** The source's box in the repeat's coordinates (a boolean group's result, a group's items). */
let boxOf: (u: IUI, g: Group) => G.Rect | null = (u, g) => {
  const b = u.getBounds('box', g)
  return Number.isFinite(b.x) ? b : null
}
/** structure.ts hands its item box in (it knows boolean results and masks; importing it here would be a cycle). */
export const useItemBox = (fn: typeof boxOf) => void (boxOf = fn)

const made = new WeakMap<Group, string>()

/** Make the copies again if the source or the settings changed. True when they did. */
export function refresh(g: Group): boolean {
  const src = sourceOf(g)
  const copies = copiesOf(g)
  if (!src || !copies) return false
  const spec = specOf(g)
  const guide = spec.kind === 'path' ? guideOf(g) : undefined
  if (spec.kind === 'path' && !guide) return false
  const gm = guide?.localTransform
  const gd = guide && gm ? `${pathString(guide)}@${gm.a},${gm.b},${gm.c},${gm.d},${gm.e},${gm.f}` : ''
  const key = `${JSON.stringify(spec)}|${JSON.stringify(src.toJSON())}|${gd}`
  if (made.get(g) === key && (spec.kind === 'path' || copies.children.length === Math.max(0, Math.round(spec.count) - 1))) return false
  made.set(g, key)
  const box = boxOf(src, g)
  copies.clear()
  if (!box) return true
  const base = src.localTransform
  // Along a path the source is drawn invisibly; its copies get its own opacity.
  const shown = spec.kind === 'path' ? hiddenOpacity(src) : null
  const list = placements(spec, box, guide && gm ? G.transformPath(pathString(guide), gm) : '').map((m) => {
    const c = src.clone() as IUI
    c.set({ editable: false, locked: undefined, name: undefined } as never)
    if (shown !== null) c.set({ opacity: shown, data: withoutHidden(c) } as never)
    c.setTransform(G.multiply(m, base))
    return c
  })
  if (list.length) copies.add(list)
  return true
}

// Drawn invisibly (the source and path of a repeat along a path): opacity 0, their own kept in `data.op0`, a path hit
// by its whole area.
const withoutHidden = (u: IUI) => {
  const { op0: _o, ...data } = (u.data ?? {}) as Record<string, unknown>
  return data
}
const hiddenOpacity = (u: IUI) => (u.data?.op0 as number | undefined) ?? u.opacity ?? 1
function hide(u: IUI) {
  if (u.data?.op0 !== undefined) return
  u.set({ data: { ...u.data, op0: u.opacity ?? 1 }, opacity: 0, ...(u.tag === 'Path' ? { hitFill: 'all' } : {}) } as never)
}
function show(u: IUI) {
  if (u.data?.op0 === undefined) return
  u.set({ opacity: hiddenOpacity(u), data: withoutHidden(u), ...(u.tag === 'Path' ? { hitFill: 'path' } : {}) } as never)
}

/** Settings a repeat needs on the board (also after loading a doc). */
export function prepareRepeat(g: Group) {
  g.set({ editable: true, hitChildren: false, editInner: 'ArtexNone' } as never)
  copiesOf(g)?.set({ editable: false } as never)
  sourceOf(g)?.set({ editable: true, editInner: 'ArtexNone' } as never)
  guideOf(g)?.set({ editable: true, editInner: 'ArtexNone' } as never)
}

/** An item → copies of it along a path, the two of them in a live repeat where the higher one was. One undo step. */
export function makeRepeatAlong(item: IUI, guide: Path, history: History): Group | null {
  const parent = item.parent as Group | null
  if (!parent || guide.parent !== parent) return null
  const g = new Group({ data: { vector: 1, repeat: { ...REPEAT_DEFAULTS.path } } })
  const copies = new Group({ data: { repCopies: 1 } })
  history.record([g, item, guide], () => {
    parent.addAt(g, Math.max(parent.children.indexOf(item), parent.children.indexOf(guide)) + 1)
    item.dropTo(g)
    guide.dropTo(g)
    guide.data = { ...guide.data, repGuide: 1 }
    hide(item)
    hide(guide)
    g.add(copies)
    prepareRepeat(g)
    refresh(g)
  })
  return g
}

/** An item → a live repeat in its place. One undo step. */
export function makeRepeat(item: IUI, kind: RepeatSpec['kind'], history: History): Group | null {
  const parent = item.parent as Group | null
  if (!parent) return null
  const g = new Group({ data: { vector: 1, repeat: { ...REPEAT_DEFAULTS[kind] } } })
  const copies = new Group({ data: { repCopies: 1 } })
  history.record([g, item], () => {
    parent.addAt(g, parent.children.indexOf(item) + 1)
    item.dropTo(g)
    g.add(copies)
    prepareRepeat(g)
    refresh(g)
  })
  return g
}

export function setSpec(g: Group, patch: Partial<RepeatSpec>) {
  g.data = { ...g.data, repeat: { ...specOf(g), ...patch } }
  refresh(g)
}

/** A repeat → its source and the copies as items of their own, where it was (along a path: the path, shown again, and
 *  the copies; the source goes). One undo step. */
export function expandRepeat(g: Group, history: History): IUI[] {
  const parent = g.parent as Group | null
  const src = sourceOf(g)
  const copies = copiesOf(g)
  if (!parent || !src || !copies) return []
  refresh(g)
  const guide = guideOf(g)
  if (isAlongPath(g) && guide) {
    const placed = copies.children.map((c) => {
      const k = c.clone() as IUI
      k.set({ editable: true } as never)
      k.setTransform(G.multiply(G.multiply(g.localTransform, copies.localTransform), c.localTransform))
      return k
    })
    const gm = G.multiply(g.localTransform, guide.localTransform)
    history.record([g, guide, ...placed], () => {
      let at = parent.children.indexOf(g)
      guide.dropTo(parent, at++)
      show(guide)
      const { repGuide: _r, ...data } = (guide.data ?? {}) as Record<string, unknown>
      guide.data = data as never
      guide.setTransform(gm)
      for (const k of placed) parent.addAt(k, at++)
      g.remove()
    })
    return [guide, ...placed]
  }
  const items = copies.children.map((c) => {
    const k = c.clone() as IUI
    k.set({ editable: true } as never)
    k.setTransform(G.multiply(g.localTransform, c.localTransform))
    return k
  })
  history.record([g, src, ...items], () => {
    let at = parent.children.indexOf(g)
    src.dropTo(parent, at++)
    for (const k of items) parent.addAt(k, at++)
    g.remove()
  })
  return [src, ...items]
}
