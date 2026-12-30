/** Where new cards and frames go on the canvas (page coordinates). The canvas moves them afterwards. */
import { caps, frameRect, gridOf, parseBox, type VersionMedia } from '@studio/core'
import type { FrameRow, Project, StackRow } from './project.ts'

export const CARD = 160 // long side of a new card's image, px (small beside the chat text)
export const LABEL = 30 // label strip under the image
export const GAP = 40
const PAD = 40 // inside a frame, around its cards
const HEADER = 0 // tldraw draws the frame name above the frame

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** Card size for an image of w×h (or an aspect ratio). */
export function cardSize(w: number, h: number) {
  const s = CARD / Math.max(w, h, 1)
  return { w: Math.round(Math.max(40, w * s)), h: Math.round(Math.max(40, h * s)) + LABEL }
}

/** Card size for a version: an animation shows one cell (core animation.ts), everything else its whole picture. */
export function versionCardSize(img: { w: number; h: number; media?: VersionMedia | null }) {
  const g = gridOf(img.media)
  if (!g) return cardSize(img.w, img.h)
  const r = frameRect(g, img.w, img.h, 0)
  return cardSize(Math.max(1, r.w), Math.max(1, r.h))
}

/** Card size for a stack, from its active image, its box on the source, or square. */
export function stackCardSize(p: Project, s: StackRow) {
  // An empty card: its pixel size, with no label strip.
  if (s.data.size) {
    const c = cardSize(s.data.size.w, s.data.size.h)
    return { w: c.w, h: c.h - LABEL }
  }
  const img = s.active_image ? p.image(s.active_image) : null
  if (img) return versionCardSize(img)
  const box = parseBox(s.data.box?.rect ?? '')
  const src = s.data.box && p.image(s.data.box.image)
  if (box && src) return cardSize((box[2] - box[0]) * src.w, (box[3] - box[1]) * src.h)
  return cardSize(1, 1)
}

function occupied(p: Project, skip?: Set<string>): Rect[] {
  const rects: Rect[] = p.frames().map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }))
  for (const s of p.stacks()) if (s.x != null && s.y != null && !s.frame && !skip?.has(s.id)) rects.push({ x: s.x, y: s.y, w: s.w ?? CARD, h: s.h ?? CARD })
  return rects
}

/** Top-left for a free w×h region (at least `gap` from every rect) nearest `to` (a card, or a point as a 0×0 rect),
 *  edge to edge: inside `view` first when one is given, else anywhere. Among equally near spots, one lined up with the
 *  card's top or left edge wins (centred on a point). Candidates line up with the rects' and the view's edges. */
function nearestFree(rects: Rect[], w: number, h: number, to: Rect, view?: Rect | null, gap = GAP) {
  const clear = (x: number, y: number) => !rects.some((r) => x < r.x + r.w + gap && r.x < x + w + gap && y < r.y + r.h + gap && r.y < y + h + gap)
  const cx = to.x + to.w / 2, cy = to.y + to.h / 2
  // Ties go the way cards read: right, then below, then left or above.
  const score = (x: number, y: number) => {
    const dx = Math.max(0, x - (to.x + to.w), to.x - (x + w)), dy = Math.max(0, y - (to.y + to.h), to.y - (y + h))
    const left = dx > 0 && x < to.x, above = dy > 0 && y < to.y, below = dy > 0 && y > to.y
    const fine = to.w ? Math.min(Math.abs(x - to.x), Math.abs(y - to.y)) : Math.hypot(x + w / 2 - cx, y + h / 2 - cy)
    return Math.hypot(dx, dy) + (left ? gap / 2 : 0) + (above ? gap / 2 : below ? gap / 4 : 0) + fine / 100
  }
  const xs = new Set([cx - w / 2, to.x, ...rects.flatMap((r) => [r.x, r.x + r.w - w, r.x + r.w + gap, r.x - gap - w])])
  const ys = new Set([cy - h / 2, to.y, ...rects.flatMap((r) => [r.y, r.y + r.h - h, r.y + r.h + gap, r.y - gap - h])])
  if (view) {
    for (const x of [view.x + gap, view.x + view.w - gap - w]) xs.add(x)
    for (const y of [view.y + gap, view.y + view.h - gap - h]) ys.add(y)
  }
  // Right of everything is always free: nothing further than that needs looking at.
  const far = { x: Math.max(cx - w / 2, ...rects.map((r) => r.x + r.w + gap * 4)), y: to.w ? to.y : cy - h / 2 }
  const best = (keep: (x: number, y: number) => boolean) => {
    const list: { x: number; y: number; d: number }[] = []
    for (const x of xs) for (const y of ys) if (keep(x, y)) list.push({ x, y, d: score(x, y) })
    list.sort((a, b) => a.d - b.d)
    return list.find((c) => clear(c.x, c.y))
  }
  const inView = view && w <= view.w && h <= view.h ? best((x, y) => x >= view.x && y >= view.y && x + w <= view.x + view.w && y + h <= view.y + view.h) : undefined
  const bound = score(far.x, far.y)
  const spot = inView ?? best((x, y) => score(x, y) < bound) ?? far
  return { x: Math.round(spot.x), y: Math.round(spot.y) }
}

/** Top-left for a new w×h region with nothing to sit next to: the free space nearest the middle of what the user is
 *  looking at (in view if it fits there), or right of everything when the view isn't known. */
export function freeSpot(p: Project, w: number, h: number): { x: number; y: number } {
  const rects = occupied(p)
  if (p.view) return nearestFree(rects, w, h, { x: p.view.x + p.view.w / 2, y: p.view.y + p.view.h / 2, w: 0, h: 0 }, p.view)
  if (!rects.length) return { x: 0, y: 0 }
  const top = Math.min(...rects.map((r) => r.y))
  const right = Math.max(...rects.map((r) => r.x + r.w))
  let spot = { x: right + GAP * 4, y: top }
  // Rare: something sits further down at that x; step down until clear.
  while (rects.some((r) => overlaps(r, { ...spot, w, h }))) spot = { ...spot, y: spot.y + h + GAP }
  return spot
}

/** A new empty frame placed in free space; grows as cards are added. */
export function newFrame(p: Project, name: string, cols = 4, card = cardSize(1, 1)): FrameRow {
  const w = PAD * 2 + cols * card.w + (cols - 1) * GAP
  const h = PAD * 2 + HEADER + card.h
  return p.upsertFrame({ name, ...freeSpot(p, w, h), w, h })
}

/** Put cards into a frame at the next free grid slots (row-major), growing the frame to fit. */
export function addToFrame(p: Project, frameId: string, stacks: { id: string; w: number; h: number }[], cols?: number) {
  const f = p.frame(frameId)
  if (!f || !stacks.length) return
  const cell = { w: Math.max(...stacks.map((s) => s.w)), h: Math.max(...stacks.map((s) => s.h)) }
  const members = p.stacks().filter((s) => s.frame === frameId && s.x != null)
  const taken: Rect[] = members.map((s) => ({ x: s.x!, y: s.y!, w: s.w ?? cell.w, h: s.h ?? cell.h }))
  const perRow = cols ?? Math.max(1, Math.floor((f.w - PAD * 2 + GAP) / (cell.w + GAP)))
  let slot = 0
  for (const s of stacks) {
    let r: Rect
    do {
      const col = slot % perRow
      const row = Math.floor(slot / perRow)
      r = { x: f.x + PAD + col * (cell.w + GAP), y: f.y + PAD + HEADER + row * (cell.h + GAP), w: s.w, h: s.h }
      slot++
    } while (taken.some((t) => overlaps(t, r)))
    taken.push(r)
    p.updateStack(s.id, { x: r.x, y: r.y, w: s.w, h: s.h, frame: frameId })
  }
  fitFrame(p, frameId)
}

/** Grow a frame so all its cards fit inside with padding (never shrinks below its current size). */
export function fitFrame(p: Project, frameId: string) {
  const f = p.frame(frameId)
  if (!f) return
  const members = p.stacks().filter((s) => s.frame === frameId && s.x != null)
  if (!members.length) return
  const right = Math.max(...members.map((s) => s.x! + (s.w ?? CARD))) + PAD
  const bottom = Math.max(...members.map((s) => s.y! + (s.h ?? CARD))) + PAD
  p.upsertFrame({ id: f.id, w: Math.max(f.w, right - f.x), h: Math.max(f.h, bottom - f.y) })
}

/** Place cards in a row next to an anchor card (e.g. variations beside their source), avoiding overlaps. */
export function placeBeside(p: Project, anchorId: string, stacks: { id: string; w: number; h: number }[]) {
  const a = p.stack(anchorId)
  if (!a || a.x == null || a.y == null) {
    placeLoose(p, stacks)
    return
  }
  if (a.frame) {
    addToFrame(p, a.frame, stacks)
    return
  }
  // The row goes in the free space nearest the anchor (right of it when that is clear), in view when the anchor is.
  const aw = a.w ?? CARD, ah = a.h ?? CARD
  const ids = new Set(stacks.map((s) => s.id))
  const rects = occupied(p, ids)
  const w = stacks.reduce((n, s) => n + s.w + GAP, -GAP)
  const h = Math.max(...stacks.map((s) => s.h))
  const rect = { x: a.x, y: a.y, w: aw, h: ah }
  const view = p.view && overlaps(p.view, rect) ? p.view : null
  let { x, y } = nearestFree(rects, w, h, rect, view)
  for (const s of stacks) {
    p.updateStack(s.id, { x, y, w: s.w, h: s.h, frame: null })
    x += s.w + GAP
  }
}

/** A card that is about another (the agent's note): in the free space nearest it (right of it when that is clear),
 *  loose on the canvas even when the anchor is in a frame. */
export function placeNextTo(p: Project, anchorId: string, s: { id: string; w: number; h: number }) {
  const a = p.stack(anchorId)
  if (!a || a.x == null || a.y == null) return placeLoose(p, [s])
  const aw = a.w ?? CARD, ah = a.h ?? CARD
  const cards: Rect[] = p.stacks().filter((o) => o.id !== s.id && o.x != null && o.y != null).map((o) => ({ x: o.x!, y: o.y!, w: o.w ?? CARD, h: o.h ?? CARD }))
  const rect = { x: a.x, y: a.y, w: aw, h: ah }
  const view = p.view && overlaps(p.view, rect) ? p.view : null
  const r = nearestFree(cards, s.w, s.h, rect, view, GAP / 2)
  p.updateStack(s.id, { x: r.x, y: r.y, w: s.w, h: s.h, frame: null })
}

/** Cards with no anchor: in a new row in free space. */
export function placeLoose(p: Project, stacks: { id: string; w: number; h: number }[], at?: { x: number; y: number }) {
  const total = stacks.reduce((a, s) => a + s.w + GAP, -GAP)
  let { x, y } = at ?? freeSpot(p, total, Math.max(...stacks.map((s) => s.h)))
  for (const s of stacks) {
    p.updateStack(s.id, { x, y, w: s.w, h: s.h, frame: null })
    x += s.w + GAP
  }
}

/** First open of an older project: give every unplaced card a spot (concept first, assets in a frame). */
export function ensureLayout(p: Project) {
  const unplaced = p.stacks().filter((s) => s.x == null)
  if (!unplaced.length) return false
  // Cards cut from a box go in a frame; the other pictures are placed loose.
  const images = unplaced.filter((s) => caps(s.kind).pictureEdits && !s.data.box)
  for (const s of images) {
    const img = s.active_image ? p.image(s.active_image) : null
    // Concepts are references: show them large.
    const size = img ? (s.id === p.meta('concept_stack', '') ? { w: 960, h: Math.round((960 * img.h) / img.w) + LABEL } : cardSize(img.w, img.h)) : cardSize(1, 1)
    placeLoose(p, [{ id: s.id, ...size }])
  }
  const assets = unplaced.filter((s) => caps(s.kind).pictureEdits && s.data.box)
  if (assets.length) {
    const sizes = assets.map((s) => ({ id: s.id, ...stackCardSize(p, s) }))
    const cell = cardSize(1, 1)
    const cols = Math.min(6, Math.ceil(Math.sqrt(assets.length * 1.5)))
    const f = newFrame(p, 'Boxes', cols, { w: cell.w, h: cell.h })
    addToFrame(p, f.id, sizes, cols)
  }
  return true
}
