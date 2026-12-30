/** Empty cards (docs/card-system.md §3.1): a card with a pixel size and nothing in it yet. It becomes whatever is put
 *  into it, in place: a transparent picture to paint on, a vector document to draw in (vector.ts), a dropped file
 *  (board.ts importImages) or a generated result (gen.ts). Its board size and pixel size stay in step: resizing the card
 *  keeps the pixels per board unit it was made with. */
import sharp from 'sharp'
import { kindSpec, type CardKind } from '@studio/core'
import { LABEL, cardSize, placeLoose } from './layout.ts'
import type { Project, StackRow } from './project.ts'

export const EMPTY_MIN = 16
export const EMPTY_MAX = 4096

const clampPx = (v: unknown, d: number) => Math.max(EMPTY_MIN, Math.min(EMPTY_MAX, Math.round(typeof v === 'number' && Number.isFinite(v) ? v : d)))

/** Board size for a pixel size (an empty card has no label strip). */
export function emptyBoardSize(px: { w: number; h: number }) {
  const s = cardSize(px.w, px.h)
  return { w: s.w, h: s.h - LABEL }
}

export interface NewEmpty {
  /** Pixel size (default 1024 × 1024). */
  size?: { w: number; h: number }
  /** Page position of the top left, and the board size (default: from the pixel size); no position: a free spot.
   *  The label defaults to 'Card', which a dropped file's name replaces. */
  x?: number
  y?: number
  w?: number
  h?: number
  label?: string
  frame?: string | null
}

export function newEmpty(p: Project, b: NewEmpty) {
  const size = { w: clampPx(b.size?.w, 1024), h: clampPx(b.size?.h, 1024) }
  const fromPx = emptyBoardSize(size)
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const w = Math.max(24, num(b.w) ?? fromPx.w)
  const h = Math.max(24, num(b.h) ?? fromPx.h)
  const frame = b.frame && p.frame(b.frame) ? b.frame : null
  const s = p.insertStack('card', { kind: 'empty', label: String(b.label ?? 'Card').slice(0, 80), w, h, frame, data: { size } })
  const x = num(b.x)
  const y = num(b.y)
  if (x != null && y != null) p.updateStack(s.id, { x, y })
  else placeLoose(p, [{ id: s.id, w, h }])
  p.touch()
  return s.id
}

export const isEmpty = (s: Pick<StackRow, 'kind'> | null | undefined): s is StackRow => s?.kind === 'empty'

/** The empty card becomes a card of `kind` in place: the label strip is added back for kinds stored with one, and the
 *  pixel size goes (the content has its own). */
export function fillKind(p: Project, s: StackRow, kind: CardKind) {
  const h = (s.h ?? 0) + (kindSpec(kind).strip ? LABEL : 0)
  p.updateStack(s.id, { kind, h, data: { size: undefined } })
}

/** Paint into an empty card: an image card with a transparent picture of its size (first version op 'paint'). */
export async function paintBlank(p: Project, id: string) {
  const s = p.stack(id)
  if (!isEmpty(s)) throw new Error('Only an empty card can be painted into this way')
  const size = s.data.size ?? { w: 1024, h: 1024 }
  const png = await sharp({ create: { width: size.w, height: size.h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer()
  const img = await p.addImage({ data: png, op: 'paint', stack: id, params: { blank: true } })
  fillKind(p, s, 'image')
  p.updateStack(id, { active_image: img.id, error: '' })
  p.touch()
  return { stack: id, image: img.id }
}

/** A board patch resizing an empty card: its pixel size follows (same pixels per board unit). */
export function resizedPx(s: StackRow, w: number | undefined, h: number | undefined) {
  const size = s.data.size
  if (!size || !s.w || !s.h || (w === undefined && h === undefined)) return undefined
  const kw = size.w / s.w
  const kh = size.h / s.h
  return { w: clampPx((w ?? s.w) * kw, size.w), h: clampPx((h ?? s.h) * kh, size.h) }
}

/** A new pixel size from the Inspector: the card keeps its width and takes the new aspect. */
export function setEmptyPx(p: Project, s: StackRow, px: { w: number; h: number }) {
  const size = { w: clampPx(px.w, 1024), h: clampPx(px.h, 1024) }
  const w = s.w ?? emptyBoardSize(size).w
  p.updateStack(s.id, { h: Math.max(24, Math.round((w * size.h) / size.w)), data: { size } })
}
