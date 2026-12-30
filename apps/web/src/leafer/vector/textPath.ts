/** Text on a path in a vector card (docs/leafer-migration.md, phase 2 step 8).
 *
 *  A text on a path is a Leafer Group (`data.textPath`: the text and its settings) holding the path it follows (first
 *  child, drawn invisibly like a boolean operand, so it can still be picked and its points edited once the group is
 *  opened) and a group of glyphs (`data.tpGlyphs`, last child): one Leafer Text per character, each standing on the path
 *  at its place along it and turned with it. Glyphs are placed here (canvas measureText of the text up to each
 *  character, so kerning stays), from a start offset along the path, aligned at its start, centre or end, on either
 *  side of the path (the right side runs it the other way), lifted by a baseline shift. They are laid out again
 *  whenever the path or the settings change (checked after every frame). The SVG writes each glyph as a <text> at
 *  the place Leafer draws it, so the saved picture matches. Ungroup gives the path back. */
import { Group, Text, type IUI, type Path } from 'leafer-editor'
import type { History } from '../history'
import * as G from './geometry'
import { pathString } from './shapes'

export interface TextPathSpec {
  text: string
  font: string
  size: number
  weight: 'normal' | 'bold'
  italic: boolean
  /** Extra space between characters. */
  spacing: number
  /** Where the text is anchored along the path, 0-1 of its length. */
  offset: number
  align: 'start' | 'center' | 'end'
  /** Left of the path's direction (on top, for a path drawn left to right) or right (it then runs the other way). */
  side: 'left' | 'right'
  /** How far the baseline sits off the path (positive: away from it). */
  shift: number
  /** A colour (#rrggbb or #rrggbbaa). */
  color: string
}

/** Fonts every system has (the saved SVG is drawn to a PNG with the system's fonts, not the page's). */
export const FONTS = ['Arial, Helvetica, sans-serif', 'Verdana, sans-serif', 'Trebuchet MS, sans-serif', 'Georgia, serif', 'Times New Roman, serif', 'Courier New, monospace', 'Impact, sans-serif']

export const TEXT_DEFAULTS: TextPathSpec = {
  text: 'Text on a path', font: FONTS[0], size: 24, weight: 'normal', italic: false, spacing: 0, offset: 0, align: 'start', side: 'left', shift: 0, color: '#e4e4e7',
}

export const isTextPath = (ui: IUI | null | undefined): ui is Group => !!ui && ui.tag === 'Group' && !!ui.data?.textPath
export const specOf = (g: Group): TextPathSpec => ({ ...TEXT_DEFAULTS, ...(g.data!.textPath as Partial<TextPathSpec>) })
export const glyphsOf = (g: Group) => g.children.find((c) => c.data?.tpGlyphs) as Group | undefined
export const guideOf = (g: Group) => g.children.find((c) => !c.data?.tpGlyphs) as Path | undefined
/** A glyph or the glyph group. */
export const isGlyph = (u: IUI) => {
  for (let k: IUI | null | undefined = u; k; k = k.parent) if (k.data?.tpGlyphs) return true
  return false
}

/** The canvas font string Leafer's Text uses. */
export const fontOf = (s: TextPathSpec) => `${s.italic ? 'italic ' : ''}${s.weight !== 'normal' ? s.weight + ' ' : ''}${s.size}px ${s.font}`

let measurer: CanvasRenderingContext2D | null = null
function measure(font: string, text: string): number {
  measurer ??= document.createElement('canvas').getContext('2d')!
  measurer.font = font
  return measurer.measureText(text).width
}

/** Each character's place: where its baseline starts and its direction (degrees). Characters past the ends of an open
 *  path, and spaces, are left out. */
export function layout(spec: TextPathSpec, d: string): { ch: string; x: number; y: number; angle: number }[] {
  const chars = [...spec.text]
  if (!chars.length || !d.trim()) return []
  const path = spec.side === 'right' ? G.reversePath(d) : d
  const total = G.pathLength(path)
  const font = fontOf(spec)
  // Where each character starts: the width of the text before it (kerning included), plus the spacing.
  const xs: number[] = []
  let prefix = ''
  for (let i = 0; i <= chars.length; i++) {
    xs.push(measure(font, prefix) + spec.spacing * i)
    prefix += chars[i] ?? ''
  }
  const width = xs[chars.length] - spec.spacing
  const anchor = spec.offset * total - (spec.align === 'center' ? width / 2 : spec.align === 'end' ? width : 0)
  const mids = chars.map((_, i) => anchor + (xs[i] + xs[i + 1] - spec.spacing) / 2)
  const frames = G.framesAlong(path, mids)
  const out: { ch: string; x: number; y: number; angle: number }[] = []
  chars.forEach((ch, i) => {
    const f = frames[i]
    if (!f || !ch.trim()) return
    const adv = xs[i + 1] - xs[i] - spec.spacing
    const tx = Math.cos(f.angle)
    const ty = Math.sin(f.angle)
    // The character stands on the path at its middle: its baseline starts half its width back, lifted by the shift
    // (to the left of the direction, y down).
    out.push({ ch, x: f.x - tx * (adv / 2) + ty * spec.shift, y: f.y - ty * (adv / 2) - tx * spec.shift, angle: (f.angle * 180) / Math.PI })
  })
  return out
}

/** Where a Text's baseline is, below its top (Leafer's: with lineHeight = fontSize, 0.85 of it). */
const baselineOf = (size: number) => size - (size - size * 0.7) / 2

const laid = new WeakMap<Group, string>()

/** Lay the glyphs out again if the path or the settings changed. True when they did. */
export function refresh(g: Group): boolean {
  const guide = guideOf(g)
  const glyphs = glyphsOf(g)
  if (!guide || !glyphs) return false
  const spec = specOf(g)
  const m = guide.localTransform
  const d = pathString(guide)
  const key = `${JSON.stringify(spec)}|${d}|${m.a},${m.b},${m.c},${m.d},${m.e},${m.f}`
  if (laid.get(g) === key) return false
  laid.set(g, key)
  glyphs.clear()
  const B = baselineOf(spec.size)
  const list = layout(spec, G.transformPath(d, m)).map((c) => {
    const a = (c.angle * Math.PI) / 180
    // The Text's top left, so that its baseline start lands on the place.
    return new Text({
      text: c.ch, fontFamily: spec.font, fontSize: spec.size, fontWeight: spec.weight, italic: spec.italic || undefined, lineHeight: spec.size,
      fill: spec.color, x: c.x + Math.sin(a) * B, y: c.y - Math.cos(a) * B, rotation: c.angle, editable: false,
    } as never)
  })
  if (list.length) glyphs.add(list)
  return true
}

function hideGuide(p: Path) {
  p.set({ data: { ...p.data, op0: p.opacity ?? 1 }, opacity: 0, hitFill: 'all' } as never)
}
function showGuide(p: Path) {
  const { op0, ...data } = (p.data ?? {}) as Record<string, unknown>
  p.set({ data, opacity: (op0 as number | undefined) ?? 1, hitFill: 'path' } as never)
}

/** Settings a text on a path needs on the board (also after loading a doc). */
export function prepareTextPath(g: Group) {
  g.set({ editable: true, hitChildren: false, editInner: 'ArtexNone' } as never)
  glyphsOf(g)?.set({ editable: false } as never)
  guideOf(g)?.set({ editable: true, editInner: 'ArtexNone' } as never)
}

/** A path → text on it, in its place. One undo step. */
export function makeTextPath(path: Path, history: History, spec: Partial<TextPathSpec> = {}): Group | null {
  const parent = path.parent as Group | null
  if (!parent) return null
  const g = new Group({ data: { vector: 1, textPath: { ...TEXT_DEFAULTS, ...spec } } })
  const glyphs = new Group({ data: { tpGlyphs: 1 } })
  history.record([g, path], () => {
    parent.addAt(g, parent.children.indexOf(path) + 1)
    path.dropTo(g)
    hideGuide(path)
    g.add(glyphs)
    prepareTextPath(g)
    refresh(g)
  })
  return g
}

export function setSpec(g: Group, patch: Partial<TextPathSpec>) {
  g.data = { ...g.data, textPath: { ...specOf(g), ...patch } }
  refresh(g)
}

/** Text on a path → the path again (shown), where it was; the text goes. One undo step. */
export function detach(g: Group, history: History): IUI[] {
  const parent = g.parent as Group | null
  const guide = guideOf(g)
  if (!parent || !guide) return []
  history.record([g, guide], () => {
    guide.dropTo(parent, parent.children.indexOf(g))
    showGuide(guide)
    g.remove()
  })
  return [guide]
}

/** The glyphs as SVG <text>s, each placed by `m` (the doc matrix of the group) and its own matrix, at the baseline
 *  Leafer draws it on. */
export function glyphsSVG(g: Group, m: G.Matrix, esc: (s: string) => string, num: (v: number) => number, fill: (color: string) => string): string[] {
  const glyphs = glyphsOf(g)
  if (!glyphs) return []
  const spec = specOf(g)
  const mg = G.multiply(m, glyphs.localTransform)
  const font = `font-family="${esc(spec.font)}" font-size="${num(spec.size)}"${spec.weight !== 'normal' ? ` font-weight="${spec.weight}"` : ''}${spec.italic ? ' font-style="italic"' : ''}`
  return glyphs.children.map((t) => {
    const mt = G.multiply(mg, t.localTransform)
    const row = (t as Text).textDrawData?.rows?.[0] as { x?: number; y?: number } | undefined
    const x = row?.x ?? 0
    const y = row?.y ?? baselineOf(spec.size)
    return `<text transform="matrix(${[mt.a, mt.b, mt.c, mt.d, mt.e, mt.f].map(num).join(' ')})" x="${num(x)}" y="${num(y)}" ${font} ${fill(spec.color)}>${esc(String((t as Text).text ?? ''))}</text>`
  })
}
