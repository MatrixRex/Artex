// Animation cards (docs/card-system.md §3.4): a version is a sprite sheet (its poster) plus a grid in its media meta
// ({ type: 'animation', files: { source?: the imported GIF }, meta: AnimGrid }). Shared by the server (import, export,
// edits) and the web app (drawing a frame, the grid editor).
import type { VersionMedia } from './kinds.ts'

export type AnimLoop = 'loop' | 'pingpong'

/** The frames of a sheet: cols × rows cells in reading order, the first `count` used. Margin and gap are fractions of
 *  the sheet's width (x) and height (y), so the grid survives an edit that changes the sheet's resolution. */
export interface AnimGrid {
  cols: number
  rows: number
  count: number
  fps: number
  loop: AnimLoop
  /** Outer margin, left / right (mx) and top / bottom (my). */
  mx?: number
  my?: number
  /** Gap between cells. */
  gx?: number
  gy?: number
}

export const ANIM_FPS = 8
export const DEFAULT_GRID: AnimGrid = { cols: 4, rows: 2, count: 8, fps: ANIM_FPS, loop: 'loop' }

const int = (v: unknown, d: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(typeof v === 'number' && Number.isFinite(v) ? v : d)))
const frac = (v: unknown) => Math.max(0, Math.min(0.45, typeof v === 'number' && Number.isFinite(v) ? v : 0))

/** A grid as stored or sent, made safe (counts in range, fractions small enough to leave room for the cells). */
export function cleanGrid(g: Partial<AnimGrid> | null | undefined): AnimGrid {
  const cols = int(g?.cols, DEFAULT_GRID.cols, 1, 64)
  const rows = int(g?.rows, DEFAULT_GRID.rows, 1, 64)
  const out: AnimGrid = {
    cols, rows, count: int(g?.count, cols * rows, 1, cols * rows), fps: int(g?.fps, ANIM_FPS, 1, 60), loop: g?.loop === 'pingpong' ? 'pingpong' : 'loop',
  }
  const mx = frac(g?.mx), my = frac(g?.my), gx = frac(g?.gx), gy = frac(g?.gy)
  // The cells must keep at least a fifth of the sheet.
  if (2 * mx + (cols - 1) * gx < 0.8) Object.assign(out, mx ? { mx } : {}, gx ? { gx } : {})
  if (2 * my + (rows - 1) * gy < 0.8) Object.assign(out, my ? { my } : {}, gy ? { gy } : {})
  return out
}

/** The grid of a version's media (null: not an animation). */
export const gridOf = (m: VersionMedia | null | undefined): AnimGrid | null => (m?.type === 'animation' ? cleanGrid(m.meta as Partial<AnimGrid>) : null)

/** One cell's size in pixels on a w × h sheet. */
export function cellSize(g: AnimGrid, w: number, h: number) {
  return {
    w: (w * (1 - 2 * (g.mx ?? 0) - (g.cols - 1) * (g.gx ?? 0))) / g.cols,
    h: (h * (1 - 2 * (g.my ?? 0) - (g.rows - 1) * (g.gy ?? 0))) / g.rows,
  }
}

/** Frame i's rectangle in pixels on a w × h sheet. */
export function frameRect(g: AnimGrid, w: number, h: number, i: number) {
  const c = cellSize(g, w, h)
  const col = i % g.cols
  const row = Math.floor(i / g.cols)
  return { x: w * (g.mx ?? 0) + col * (c.w + w * (g.gx ?? 0)), y: h * (g.my ?? 0) + row * (c.h + h * (g.gy ?? 0)), w: c.w, h: c.h }
}

/** The frame shown `ms` after playing started: in order and round again, or back and forth (pingpong). */
export function frameAt(g: AnimGrid, ms: number) {
  const n = g.count
  if (n <= 1) return 0
  const step = Math.floor((Math.max(0, ms) * g.fps) / 1000)
  if (g.loop === 'loop') return step % n
  const period = 2 * n - 2
  const k = step % period
  return k < n ? k : period - k
}

/** The media of an animation version. */
export const animMedia = (grid: AnimGrid, source?: string): VersionMedia => ({ type: 'animation', files: source ? { source } : {}, meta: { ...cleanGrid(grid) } as Record<string, unknown> })
