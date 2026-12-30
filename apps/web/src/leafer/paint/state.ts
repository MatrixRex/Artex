/** What the paint panels show: the card in Paint mode, the paint tool picked, which brush each tool paints with (as
 *  in Procreate, the brush, eraser, smudge, clone and healing tools each keep their own), the size and opacity set for
 *  each brush, the colours, and each card's layers (layers.ts keeps them). Brushes themselves are in brushLibrary.ts. */
import { useMemo } from 'react'
import { create } from 'zustand'
import type { PaintBlend } from '../../lib/types'
import type { BrushOptions } from './brush'
import { brushById, useBrushLib } from './brushLibrary'

/** crop: Image edit's crop / extend handles (CropEditor) instead of painting. */
export type PaintTool = 'brush' | 'eraser' | 'clone' | 'heal' | 'smudge' | 'fill' | 'lasso' | 'mask' | 'crop'

/** The tools that paint with a brush of their own. */
export type DabTool = 'brush' | 'eraser' | 'clone' | 'heal' | 'smudge'
export const DAB_TOOLS: DabTool[] = ['brush', 'eraser', 'clone', 'heal', 'smudge']

/** The brush a tool uses: its own, or (fill, the mask brush) the brush tool's. */
export const brushTool = (t: PaintTool): DabTool => ((DAB_TOOLS as string[]).includes(t) ? (t as DabTool) : 'brush')

export const BLEND_MODES: { id: PaintBlend; label: string }[] = [
  { id: 'normal', label: 'Normal' },
  { id: 'multiply', label: 'Multiply' },
  { id: 'screen', label: 'Screen' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'darken', label: 'Darken' },
  { id: 'lighten', label: 'Lighten' },
  { id: 'color-dodge', label: 'Colour dodge' },
  { id: 'color-burn', label: 'Colour burn' },
  { id: 'hard-light', label: 'Hard light' },
  { id: 'soft-light', label: 'Soft light' },
  { id: 'difference', label: 'Difference' },
  { id: 'exclusion', label: 'Exclusion' },
  { id: 'hue', label: 'Hue' },
  { id: 'saturation', label: 'Saturation' },
  { id: 'color', label: 'Colour' },
  { id: 'luminosity', label: 'Luminosity' },
]

export interface LayerSummary {
  id: string
  name: string
  opacity: number
  blend: PaintBlend
  visible: boolean
}

export interface CardLayers {
  image: string
  layers: LayerSummary[]
  active: string | null
  saving: boolean
  /** Something is selected. */
  selection: boolean
}

interface PaintState {
  /** The card open in Image edit (docs/card-system.md §3.2: paint and crop): its tools are in the strip, its layers on the left. */
  card: string | null
  tool: PaintTool
  /** Which brush (library id) each tool paints with. */
  toolBrush: Record<DabTool, string>
  /** The size and opacity set in the bar, by brush (a brush not here uses its own). */
  sizes: Record<string, { size?: number; opacity?: number }>
  color: string
  /** The second colour (X swaps it with the brush's). */
  secondary: string
  /** Fill: how far a colour may be from the clicked one (0..1). */
  tolerance: number
  /** By card (stack id). */
  cards: Record<string, CardLayers>
}

const KEY = 'studio.paint.brushes'
const OLD_KEY = 'studio.paint.brush'
type Saved = Pick<PaintState, 'toolBrush' | 'sizes' | 'color' | 'secondary'>
const DEFAULT: Saved = { toolBrush: { brush: 'soft', eraser: 'soft', clone: 'soft', heal: 'soft', smudge: 'soft' }, sizes: {}, color: '#e11d48', secondary: '#ffffff' }

function saved(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (v) return { ...DEFAULT, ...v, toolBrush: { ...DEFAULT.toolBrush, ...v.toolBrush } }
    // Before the library: keep the colours.
    const old = JSON.parse(localStorage.getItem(OLD_KEY) ?? 'null')
    if (old?.brush) return { ...DEFAULT, color: old.brush.color ?? DEFAULT.color, secondary: old.secondary ?? DEFAULT.secondary }
  } catch {
    /* storage unavailable */
  }
  return DEFAULT
}

export const usePaint = create<PaintState>(() => ({ card: null, tool: 'brush', ...saved(), tolerance: 0.12, cards: {} }))

usePaint.subscribe((s, prev) => {
  if (s.toolBrush === prev.toolBrush && s.sizes === prev.sizes && s.color === prev.color && s.secondary === prev.secondary) return
  try {
    localStorage.setItem(KEY, JSON.stringify({ toolBrush: s.toolBrush, sizes: s.sizes, color: s.color, secondary: s.secondary }))
  } catch {
    /* storage unavailable */
  }
})

/** The brush a tool paints with, with its size and opacity from the bar and the colour. */
export function brushFor(tool: PaintTool = usePaint.getState().tool): BrushOptions {
  const s = usePaint.getState()
  const id = s.toolBrush[brushTool(tool)]
  const b = brushById(id)
  const own = s.sizes[b.id] ?? {}
  return { ...b, size: own.size ?? b.size, opacity: own.opacity ?? b.opacity, color: s.color }
}

/** The current tool's brush, kept up to date. */
export function useBrush(): BrushOptions {
  const tool = usePaint((s) => s.tool)
  const id = usePaint((s) => s.toolBrush[brushTool(s.tool)])
  const own = usePaint((s) => s.sizes[id])
  const color = usePaint((s) => s.color)
  const lib = useBrushLib((s) => s.saved)
  return useMemo(() => brushFor(tool), [tool, id, own, color, lib])
}

/** The size or opacity of the current tool's brush (kept for that brush). */
export function setBrushSize(v: { size?: number; opacity?: number }) {
  const b = brushFor()
  usePaint.setState((s) => ({ sizes: { ...s.sizes, [b.id]: { ...s.sizes[b.id], ...v } } }))
}

/** The current tool paints with this brush. */
export const pickBrush = (id: string, tool: PaintTool = usePaint.getState().tool) =>
  usePaint.setState((s) => ({ toolBrush: { ...s.toolBrush, [brushTool(tool)]: id } }))

export const setColor = (color: string) => usePaint.setState({ color })

/** Swap the brush colour and the second colour (X). */
export const swapColors = () => usePaint.setState((s) => ({ secondary: s.color, color: s.secondary }))

/** "#rrggbb" → 0..1 channels. */
export function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
