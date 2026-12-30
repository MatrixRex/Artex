/** The style the vector tools draw with (docs/ui-redesign.md §3.3): a fill, a stroke, its width and the stroke options
 *  that matter, in the card's own paint model (paint.ts: a colour string is a solid paint), not the mark style. Each
 *  tool family remembers its last used style, as in Figma, kept in this browser. */
import { create } from 'zustand'
import type { Tool } from '../tools'

export interface VectorStyle {
  /** #rrggbb or #rrggbbaa; null: none. */
  fill: string | null
  stroke: string | null
  strokeWidth: number
  strokeAlign: 'inside' | 'center' | 'outside'
  strokeCap: 'none' | 'round' | 'square'
  strokeJoin: 'miter' | 'round' | 'bevel'
  /** Dash length (0: a solid line); the gap is the same. */
  dash: number
}

/** Pen and pencil; closed shapes; lines and arrows. */
export type StyleFamily = 'pen' | 'shape' | 'line'

/** The default colours of a new shape's fill and a new line's stroke. */
export const SHAPE_FILL = '#d9d9d9'
export const LINE_STROKE = '#ffffff'

const DEFAULTS: Record<StyleFamily, VectorStyle> = {
  pen: { fill: null, stroke: LINE_STROKE, strokeWidth: 2, strokeAlign: 'center', strokeCap: 'round', strokeJoin: 'round', dash: 0 },
  shape: { fill: SHAPE_FILL, stroke: null, strokeWidth: 1, strokeAlign: 'center', strokeCap: 'none', strokeJoin: 'miter', dash: 0 },
  line: { fill: null, stroke: LINE_STROKE, strokeWidth: 2, strokeAlign: 'center', strokeCap: 'round', strokeJoin: 'round', dash: 0 },
}

export const familyOf = (tool: Tool): StyleFamily | null =>
  tool === 'pen' || tool === 'pencil' ? 'pen'
    : tool === 'rect' || tool === 'ellipse' || tool === 'polygon' || tool === 'star' ? 'shape'
      : tool === 'line' || tool === 'arrow' ? 'line'
        : null

const KEY = 'artex.vectorStyle'

function read(): Record<StyleFamily, VectorStyle> {
  const out = { ...DEFAULTS }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Record<StyleFamily, Partial<VectorStyle>>>
    for (const f of Object.keys(DEFAULTS) as StyleFamily[]) if (saved[f]) out[f] = { ...DEFAULTS[f], ...saved[f] }
  } catch {
    /* storage unavailable: the defaults */
  }
  return out
}

export const useNextStyle = create<Record<StyleFamily, VectorStyle>>(() => read())

/** Change a family's next style (and remember it). */
export function setNextStyle(family: StyleFamily, patch: Partial<VectorStyle>) {
  useNextStyle.setState((s) => ({ [family]: { ...s[family], ...patch } }))
  try {
    localStorage.setItem(KEY, JSON.stringify(useNextStyle.getState()))
  } catch {
    /* storage unavailable: not remembered */
  }
}

export const nextStyle = (family: StyleFamily) => useNextStyle.getState()[family]

/** A style as Leafer path attributes. */
export function styleProps(s: VectorStyle): Record<string, unknown> {
  return {
    fill: s.fill ?? undefined,
    stroke: s.stroke ?? undefined,
    strokeWidth: s.strokeWidth,
    strokeAlign: s.strokeAlign === 'center' ? undefined : s.strokeAlign,
    strokeCap: s.strokeCap,
    strokeJoin: s.strokeJoin,
    dashPattern: s.dash > 0 ? [s.dash, s.dash] : undefined,
  }
}
