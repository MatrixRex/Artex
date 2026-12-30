/** tldraw records → Leafer marks (docs/leafer-migration.md, 1.6). Drawing layers and free shapes saved by the tldraw
 *  canvas are converted when the Leafer canvas loads them; they are written back in the new format only when edited
 *  (the server keeps the tldraw copy, marks_tldraw). Converted: draw, highlight and line (as pen strokes), arrow, text,
 *  note (as text) and geo.
 *  Not kept: arrow bindings (arrows keep where their ends were), bend, labels on shapes and arrows, images. */
import { COLORS, DEFAULT_STYLE, type MarkColor, type MarkFill, type MarkKind, type MarkSize, type MarkStyle, applyStyle, createMark } from './marks'
import type { IUI } from 'leafer-editor'

/** tldraw's packed draw points: the first point as float32s, then float16 deltas (x, y, and pressure when `dim` is 3). */
function f16(bits: number) {
  const e = (bits >> 10) & 31
  const m = bits & 1023
  const v = e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15)
  return bits >> 15 ? -v : v
}
function decodePoints(b64: string, dim: 2 | 3): { x: number; y: number }[] {
  if (!b64) return []
  const raw = atob(b64)
  const view = new DataView(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) view.setUint8(i, raw.charCodeAt(i))
  let x = view.getFloat32(0, true)
  let y = view.getFloat32(4, true)
  const out = [{ x, y }]
  for (let o = dim * 4; o + dim * 2 <= view.byteLength; o += dim * 2) {
    x += f16(view.getUint16(o, true))
    y += f16(view.getUint16(o + 2, true))
    out.push({ x, y })
  }
  return out
}

interface TlShape {
  id: string
  typeName: 'shape'
  type: string
  parentId: string
  x: number
  y: number
  rotation?: number
  props: Record<string, any>
}

const asColor = (c: unknown): MarkColor => (COLORS.includes(c as MarkColor) ? (c as MarkColor) : 'black')
const asSize = (s: unknown): MarkSize => (['s', 'm', 'l', 'xl'].includes(s as string) ? (s as MarkSize) : 'm')
const asFill = (f: unknown): MarkFill => (f === 'solid' || f === 'fill' ? 'solid' : f === 'semi' || f === 'pattern' ? 'semi' : 'none')
const styleOf = (p: Record<string, any>): MarkStyle => ({ ...DEFAULT_STYLE, color: asColor(p.color), size: asSize(p.size), fill: asFill(p.fill) })

/** Plain text of tldraw rich text (a TipTap document) or an old plain `text` prop. */
export function plainText(p: Record<string, any>): string {
  if (typeof p.text === 'string') return p.text
  const walk = (n: any): string => (n?.type === 'text' ? (n.text ?? '') : Array.isArray(n?.content) ? n.content.map(walk).join(n.type === 'doc' ? '\n' : '') : '')
  return p.richText ? walk(p.richText) : ''
}

function points(p: Record<string, any>): number[] {
  const out: number[] = []
  for (const seg of p.segments ?? []) {
    const pts = typeof seg.path === 'string' ? decodePoints(seg.path, seg.dim === 2 ? 2 : 3) : (seg.points ?? [])
    for (const v of pts) out.push(v.x, v.y)
  }
  return out
}

function convertShape(s: TlShape, dx: number, dy: number): IUI | null {
  const p = s.props ?? {}
  const scale = typeof p.scale === 'number' && p.scale > 0 ? p.scale : 1
  const x = s.x + dx
  const y = s.y + dy
  const style = styleOf(p)
  let ui: IUI | null = null
  const make = (kind: MarkKind) => createMark(kind, 0, 0, style)
  switch (s.type) {
    case 'draw':
    case 'highlight': {
      const pts = points(p)
      if (pts.length < 2) return null
      ui = make('pen')
      ui.set({ x, y, points: pts.length === 2 ? [...pts, pts[0] + 0.1, pts[1]] : pts, scaleX: scale, scaleY: scale } as never)
      break
    }
    case 'line': {
      const pts = Object.values(p.points ?? {}).sort((a: any, b: any) => (a.index < b.index ? -1 : 1)) as { x: number; y: number }[]
      if (pts.length < 2) return null
      ui = make('pen')
      ui.set({ x, y, points: pts.flatMap((v) => [v.x, v.y]), curve: false, scaleX: scale, scaleY: scale } as never)
      break
    }
    case 'arrow': {
      ui = make('arrow')
      ui.set({ x, y, points: [p.start?.x ?? 0, p.start?.y ?? 0, p.end?.x ?? 0, p.end?.y ?? 0], startArrow: p.arrowheadStart && p.arrowheadStart !== 'none' ? 'arrow' : 'none', endArrow: p.arrowheadEnd === 'none' ? 'none' : 'arrow' } as never)
      break
    }
    case 'text': {
      ui = make('text')
      ui.set({ x, y, text: plainText(p), scaleX: scale, scaleY: scale } as never)
      break
    }
    // tldraw's sticky notes become text marks (there is no Note tool).
    case 'note': {
      ui = make('text')
      ui.set({ x, y, text: plainText(p), width: 172 * scale } as never)
      applyStyle(ui, { ...style, color: asColor(p.color) })
      break
    }
    case 'geo': {
      ui = make(p.geo === 'ellipse' || p.geo === 'oval' ? 'ellipse' : 'rect')
      ui.set({ x, y, width: Math.max(1, p.w ?? 1), height: Math.max(1, (p.h ?? 1) + (p.growY ?? 0)) })
      break
    }
    default:
      return null
  }
  if (s.rotation) ui.set({ rotation: (s.rotation * 180) / Math.PI })
  ui.id = s.id.replace(/^shape:/, '')
  return ui
}

/** Convert tldraw records whose top-level shapes have `parentOf(record)` as parent. `offset` gives the position of a
 *  parent that is not converted (a frame, for free shapes), or null to drop shapes under it. */
export function convertRecords(records: unknown[], isTop: (parentId: string) => boolean, offset: (parentId: string) => { x: number; y: number } | null = () => ({ x: 0, y: 0 })): IUI[] {
  const shapes = (records as TlShape[]).filter((r) => r && r.typeName === 'shape')
  const byId = new Map(shapes.map((s) => [s.id, s]))
  const out: IUI[] = []
  for (const s of shapes) {
    // Shapes inside other shapes (a group): add up their parents' positions.
    let dx = 0
    let dy = 0
    let parent = s.parentId
    for (let guard = 0; byId.has(parent) && guard < 20; guard++) {
      const p = byId.get(parent)!
      dx += p.x
      dy += p.y
      parent = p.parentId
    }
    if (!isTop(parent)) {
      const o = offset(parent)
      if (!o) continue
      dx += o.x
      dy += o.y
    }
    const ui = convertShape(s, dx, dy)
    if (ui) out.push(ui)
  }
  return out
}
