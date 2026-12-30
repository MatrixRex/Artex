/** Marks on the Leafer board: pen strokes, arrows, text and rectangles/ellipses. On a card
 *  they live in its drawing layer (card.marks, one per image version); elsewhere they are free shapes on the board.
 *  Every mark keeps its style in data.style (colour, size, fill) and
 *  is saved as Leafer JSON. */
import { Arrow, Ellipse, Line, Rect, Text, UI, type IUI, type IUIInputData } from 'leafer-editor'
import { loadBitmap } from '../lib/image'
import type { CardElement } from './card'

export type MarkColor = 'black' | 'grey' | 'light-violet' | 'violet' | 'blue' | 'light-blue' | 'yellow' | 'orange' | 'green' | 'light-green' | 'light-red' | 'red' | 'white'
export type MarkSize = 's' | 'm' | 'l' | 'xl'
export type MarkFill = 'none' | 'semi' | 'solid'
export interface MarkStyle {
  color: MarkColor
  size: MarkSize
  fill: MarkFill
}

export const COLORS: MarkColor[] = ['black', 'grey', 'light-violet', 'violet', 'blue', 'light-blue', 'yellow', 'orange', 'green', 'light-green', 'light-red', 'red', 'white']
// Swatch colours (dark theme), the same as the tldraw controls.
export const SWATCH: Record<MarkColor, string> = {
  black: '#e4e4e7', grey: '#9ca3af', white: '#ffffff', 'light-violet': '#e0b0ff', violet: '#a855f7', blue: '#4f8cff',
  'light-blue': '#5cc8ff', yellow: '#facc15', orange: '#fb923c', green: '#22c55e', 'light-green': '#86efac',
  'light-red': '#fca5a5', red: '#ff2d55',
}
export const STROKE: Record<MarkSize, number> = { s: 2, m: 3.5, l: 5, xl: 10 }
export const FONT_SIZE: Record<MarkSize, number> = { s: 18, m: 24, l: 36, xl: 44 }
const MARK_FONT = 'Inter, ui-sans-serif, system-ui, "Segoe UI", sans-serif'
export const DEFAULT_STYLE: MarkStyle = { color: 'red', size: 'm', fill: 'none' }

/** What kind of mark an element is (data.kind). */
export type MarkKind = 'pen' | 'arrow' | 'text' | 'rect' | 'ellipse'
export const kindOf = (ui: IUI) => ui.data?.kind as MarkKind | undefined
export const isMark = (ui: IUI) => !!kindOf(ui)

export const hexA = (hex: string, a: number) => hex + Math.round(a * 255).toString(16).padStart(2, '0')

/** Apply a style to a mark (and remember it on the mark). */
export function applyStyle(ui: IUI, style: MarkStyle) {
  const kind = kindOf(ui)
  const color = SWATCH[style.color] ?? style.color
  const w = STROKE[style.size]
  // Marks are solid (this takes a dash from before off).
  const dashPattern = undefined
  ui.data = { ...ui.data, style }
  switch (kind) {
    case 'pen':
      ui.set({ stroke: color, strokeWidth: w, dashPattern, strokeCap: 'round', strokeJoin: 'round', opacity: 1 })
      break
    case 'arrow':
      ui.set({ stroke: color, strokeWidth: w, dashPattern, strokeCap: 'round' })
      break
    case 'rect':
    case 'ellipse':
      ui.set({ stroke: color, strokeWidth: w, dashPattern, fill: style.fill === 'none' ? undefined : style.fill === 'semi' ? hexA(color, 0.3) : color })
      break
    case 'text':
      ui.set({ fill: color, fontSize: FONT_SIZE[style.size] })
      break
  }
}

// Marks rotate (cards do not: the editor's default is off). Resizing a text mark scales its font, in proportion.
const editConfigOf = (kind: MarkKind) => (kind === 'text' ? { rotateable: true, editSize: 'font-size' as const } : { rotateable: true })
const base = (kind: MarkKind, extra: IUIInputData = {}): IUIInputData => ({ editable: true, editConfig: editConfigOf(kind), data: { kind }, ...extra })

/** A new mark of a drawing tool at (x, y) in the parent's coordinates. */
export function createMark(kind: MarkKind, x: number, y: number, style: MarkStyle): IUI {
  let ui: IUI
  switch (kind) {
    case 'pen':
      ui = new Line(base(kind, { points: [x, y, x, y], curve: 0.5 }) as never)
      break
    case 'arrow':
      ui = new Arrow(base(kind, { points: [x, y, x, y], curve: 0.5, endArrow: 'arrow' }) as never)
      break
    case 'rect':
      ui = new Rect(base(kind, { x, y, width: 1, height: 1, cornerRadius: 4 }))
      break
    case 'ellipse':
      ui = new Ellipse(base(kind, { x, y, width: 1, height: 1 }))
      break
    case 'text':
      ui = new Text(base(kind, { x, y, text: '', fontWeight: 'bold', fontFamily: MARK_FONT }) as never)
      break
  }
  applyStyle(ui, style)
  return ui
}

/** Text of a text mark. */
export function markText(ui: IUI) {
  return kindOf(ui) === 'text' ? ((ui as Text).text ?? '').toString() : ''
}

type Saved = { data?: { kind?: string; style?: MarkStyle & { dash?: string } }; dashPattern?: unknown }

/** A mark saved with what the mark tools no longer have: a sticky note, a highlighter stroke, or a dash. */
export const isOldRecord = (r: unknown) => {
  const d = (r as Saved | null)?.data
  return d?.kind === 'note' || d?.kind === 'highlight' || !!(r as Saved).dashPattern || !!d?.style?.dash
}

/** A saved mark as an element. A sticky note comes back as a text mark with its words, wrapped as wide as it was (an
 *  empty one is dropped); a highlighter stroke as a marker stroke; a dashed mark solid. */
export function markFromRecord(r: unknown): IUI | null {
  const d = (r as Saved).data
  if (d?.kind !== 'note') {
    const ui = UI.one(r as never)
    // Text marks saved before resizing scaled the font.
    if (d?.kind === 'text') ui.editConfig = editConfigOf('text')
    if (!isOldRecord(r) || !d?.kind) return ui
    const { dash: _d, ...style } = (d.style ?? DEFAULT_STYLE) as MarkStyle & { dash?: string }
    if (d.kind === 'highlight') ui.data = { ...ui.data, kind: 'pen' }
    applyStyle(ui, { ...DEFAULT_STYLE, ...style })
    return ui
  }
  const n = r as { id?: string; x?: number; y?: number; width?: number; rotation?: number; scaleX?: number; scaleY?: number; data: { style?: MarkStyle }; children?: { text?: unknown }[] }
  const text = String(n.children?.[0]?.text ?? '').trim()
  if (!text) return null
  const ui = createMark('text', n.x ?? 0, n.y ?? 0, n.data.style ?? DEFAULT_STYLE)
  ui.set({ text, width: Math.max(40, (n.width ?? 200) - 28), rotation: n.rotation, scaleX: n.scaleX, scaleY: n.scaleY } as never)
  if (n.id) ui.id = n.id
  return ui
}

/** Marks as saved: Leafer JSON, each with an id (the server keeps records that have one). */
export function serialize(list: IUI[]): object[] {
  return list.filter(isMark).map((ui) => {
    if (!ui.id) ui.id = Math.random().toString(36).slice(2, 10)
    return ui.toJSON()
  })
}

/** Leafer JSON marks (not tldraw records). */
export const isLeaferRecord = (r: unknown) => !!r && typeof r === 'object' && 'tag' in (r as object) && !('typeName' in (r as object))

/** The card's image with the marks painted on, as a PNG data URL (white behind transparency). Text marks are
 *  instructions, not drawn (as with tldraw). */
export async function flattenCard(card: CardElement): Promise<string> {
  const img = card.stack.image!
  const bmp = await loadBitmap(img.file)
  const c = document.createElement('canvas')
  c.width = bmp.width
  c.height = bmp.height
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(bmp, 0, 0)
  const drawn = card.marks.children.filter((m) => kindOf(m) !== 'text')
  if (drawn.length) {
    const hidden = card.marks.children.filter((m) => !drawn.includes(m) && m.visible !== false)
    for (const m of hidden) m.visible = false
    try {
      // The picture area at the image's resolution, transparent where nothing is drawn.
      const scale = bmp.width / (card.width || 1)
      const r = await card.clip.export('png', { blob: true, scale, pixelRatio: 1, trim: false })
      const marks = await createImageBitmap(r.data as Blob)
      ctx.drawImage(marks, 0, 0, c.width, c.height)
    } finally {
      for (const m of hidden) m.visible = true
    }
  }
  return c.toDataURL('image/png')
}
