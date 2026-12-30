/** Brushes in a vector card (docs/leafer-migration.md, phase 2 step 11). A path with a brush (`data.brush`) has its
 *  stroke drawn as art along it instead of a plain line, in the stroke's paint (a brush is one colour, like
 *  Illustrator's tinted brushes):
 *  - **Stretch:** the art (x 0 to 1 along, y -0.5 to 0.5 across) is bent along each contour: its length is the
 *    contour's, its height the stroke width (times the width profile there, widths.ts).
 *  - **Scatter:** copies of the art (centred, its longer side 1) along each contour, the stroke width times `size`
 *    big, `spacing` sizes apart, each made bigger or smaller, pushed off the path and turned at random (seeded, so the
 *    same path draws the same way), turned with the path or not.
 *  The brush (its art included) is kept in the path, so a doc draws the same anywhere. The built-in brushes are below;
 *  custom ones are made from the selection's outline (Make brush) and kept in this browser.
 *  widths.ts draws the outline (Leafer's stroke hook), and toSVG and Outline stroke use it, as for width points. */
import { create } from 'zustand'
import type { IUI, Path } from 'leafer-editor'
import * as G from './geometry'

export interface Brush {
  kind: 'stretch' | 'scatter'
  name: string
  /** The art, non-zero (see above for its box). */
  art: string
  /** Stretch: the art run the other way along, or turned over across. */
  flipAlong?: boolean
  flipAcross?: boolean
  /** Scatter: copy size (times the stroke width), how much it varies (0-1), the gap between copies (times their size),
   *  how far they stray off the path (times the stroke width, either side), how much they turn (± degrees), whether
   *  they turn with the path, and the random seed. */
  size?: number
  sizeVary?: number
  spacing?: number
  scatter?: number
  rotate?: number
  along?: boolean
  seed?: number
}

export const SCATTER_DEFAULTS = { size: 1, sizeVary: 0, spacing: 1.2, scatter: 0, rotate: 0, along: true, seed: 1 }

export const brushOf = (u: IUI | null | undefined): Brush | null => {
  const b = u?.data?.brush as Brush | undefined
  return b && typeof b.art === 'string' && (b.kind === 'stretch' || b.kind === 'scatter') ? b : null
}

/** Give a path a brush (none: a plain stroke again). */
export function setBrush(p: Path, b: Brush | null) {
  const { brush: _b, ...data } = (p.data ?? {}) as Record<string, unknown>
  p.data = (b ? { ...data, brush: b } : data) as never
  p.forceUpdate('stroke')
  p.forceRender()
}

/** The same brush (its art and kind; the settings may differ). */
export const sameBrush = (a: Brush | null, b: Brush | null) => !!a && !!b && a.kind === b.kind && a.art === b.art

// -- the art --------------------------------------------------------------------------------------------------------

/** Art fitted to a brush's box: stretch to x 0..1 and y -0.5..0.5, scatter centred with its longer side 1. Non-zero. */
export function fitArt(d: string, kind: Brush['kind'], evenOdd = false): string {
  const nz = G.nonZero(d, evenOdd)
  const b = G.bounds(G.parse(nz))
  if (!b || !(b.width > 1e-9) || !(b.height > 1e-9)) return ''
  if (kind === 'stretch') return G.transformPath(nz, { a: 1 / b.width, b: 0, c: 0, d: 1 / b.height, e: -b.x / b.width, f: -b.y / b.height - 0.5 })
  const k = 1 / Math.max(b.width, b.height)
  return G.transformPath(nz, { a: k, b: 0, c: 0, d: k, e: -(b.x + b.width / 2) * k, f: -(b.y + b.height / 2) * k })
}

/** A rough edge for the charcoal brush: a band whose top and bottom wander (seeded), tapered at both ends. */
function roughBand(): string {
  let s = 7
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  const n = 48
  const top: string[] = []
  const bottom: string[] = []
  for (let i = 0; i <= n; i++) {
    const x = i / n
    const taper = Math.sin((Math.PI / 2) * Math.min(1, x * 6, (1 - x) * 3)) ** 0.5
    top.push(`${x.toFixed(4)} ${(-(0.32 + rnd() * 0.18) * taper).toFixed(4)}`)
    bottom.push(`${x.toFixed(4)} ${((0.32 + rnd() * 0.18) * taper).toFixed(4)}`)
  }
  return `M${top.join(' L')} L${bottom.reverse().join(' L')} Z`
}

/** Thin streaks of a dry brush. */
function streaks(): string {
  const rows = [
    [-0.42, 0.0, 0.82],
    [-0.22, 0.04, 1.0],
    [0.0, 0.0, 0.95],
    [0.2, 0.08, 1.0],
    [0.4, 0.02, 0.7],
  ]
  return rows.map(([y, x0, x1]) => {
    const h = 0.09
    const m = (x0 + x1) / 2
    return `M${x0} ${y} C${m} ${y - h} ${m} ${y - h} ${x1} ${y} C${m} ${y + h} ${m} ${y + h} ${x0} ${y} Z`
  }).join(' ')
}

const K = 0.5523
const circle = `M0.5 0 C0.5 ${0.5 * K} ${0.5 * K} 0.5 0 0.5 C${-0.5 * K} 0.5 -0.5 ${0.5 * K} -0.5 0 C-0.5 ${-0.5 * K} ${-0.5 * K} -0.5 0 -0.5 C${0.5 * K} -0.5 0.5 ${-0.5 * K} 0.5 0 Z`
const star = (() => {
  const pts: string[] = []
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 0.2 : 0.5
    const a = -Math.PI / 2 + (i * Math.PI) / 5
    pts.push(`${(Math.cos(a) * r).toFixed(4)} ${(Math.sin(a) * r).toFixed(4)}`)
  }
  return `M${pts.join(' L')} Z`
})()
const snowflake = [0, 60, 120]
  .map((deg) => {
    const a = (deg * Math.PI) / 180
    return G.transformPath('M-0.5 -0.05 L0.5 -0.05 L0.5 0.05 L-0.5 0.05 Z', { a: Math.cos(a), b: Math.sin(a), c: -Math.sin(a), d: Math.cos(a), e: 0, f: 0 })
  })
  .join(' ')

interface BuiltIn extends Omit<Brush, 'art'> {
  src: string
}
const BUILT_INS: BuiltIn[] = [
  { kind: 'stretch', name: 'Ink', src: 'M0 0 C0.25 -0.62 0.75 -0.62 1 0 C0.75 0.62 0.25 0.62 0 0 Z' },
  { kind: 'stretch', name: 'Brush pen', src: 'M0 0 C0 -0.5 0.15 -0.5 0.3 -0.5 C0.6 -0.45 0.85 -0.2 1 0 C0.85 0.2 0.6 0.45 0.3 0.5 C0.15 0.5 0 0.5 0 0 Z' },
  { kind: 'stretch', name: 'Charcoal', src: roughBand() },
  { kind: 'stretch', name: 'Dry brush', src: streaks() },
  { kind: 'stretch', name: 'Rails', src: 'M0 -0.5 L1 -0.5 L1 -0.3 L0 -0.3 Z M0 0.3 L1 0.3 L1 0.5 L0 0.5 Z' },
  { kind: 'stretch', name: 'Arrow', src: 'M0 -0.12 L0.8 -0.12 L0.8 -0.5 L1 0 L0.8 0.5 L0.8 0.12 L0 0.12 Z' },
  { kind: 'scatter', name: 'Dots', src: circle, size: 0.7, sizeVary: 0.3, spacing: 1.6, scatter: 0.3 },
  { kind: 'scatter', name: 'Stars', src: star, size: 1, sizeVary: 0.4, spacing: 1.3, scatter: 0.6, rotate: 30 },
  { kind: 'scatter', name: 'Sparkles', src: 'M0 -0.5 Q0.06 -0.06 0.5 0 Q0.06 0.06 0 0.5 Q-0.06 0.06 -0.5 0 Q-0.06 -0.06 0 -0.5 Z', size: 1, sizeVary: 0.5, spacing: 1.5, scatter: 0.8, rotate: 20, along: false },
  { kind: 'scatter', name: 'Leaves', src: 'M-0.5 0 C-0.2 -0.35 0.2 -0.35 0.5 0 C0.2 0.35 -0.2 0.35 -0.5 0 Z', size: 1.2, sizeVary: 0.25, spacing: 0.8, scatter: 0.25, rotate: 35 },
  { kind: 'scatter', name: 'Confetti', src: 'M-0.5 -0.5 L0.5 -0.5 L0.5 0.5 L-0.5 0.5 Z', size: 0.5, sizeVary: 0.5, spacing: 1.4, scatter: 1, rotate: 180 },
  { kind: 'scatter', name: 'Snowflakes', src: snowflake, size: 0.9, sizeVary: 0.5, spacing: 1.8, scatter: 0.8, rotate: 30 },
]

let builtIns: Brush[] | null = null
/** The built-in brushes (their art fitted once). */
export function builtInBrushes(): Brush[] {
  builtIns ??= BUILT_INS.map(({ src, ...b }) => ({ ...(b.kind === 'scatter' ? SCATTER_DEFAULTS : {}), ...b, art: fitArt(src, b.kind) }))
  return builtIns
}

// -- saved brushes ----------------------------------------------------------------------------------------------------

const BRUSHES_KEY = 'artex.vector.brushes'

function loadBrushes(): Brush[] {
  try {
    const v = JSON.parse(localStorage.getItem(BRUSHES_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((b) => brushOf({ data: { brush: b } } as never) && typeof b.name === 'string') : []
  } catch {
    return []
  }
}

/** Brushes made here (kept in this browser). */
export const useBrushes = create<{ saved: Brush[] }>(() => ({ saved: loadBrushes() }))

function storeBrushes(saved: Brush[]) {
  useBrushes.setState({ saved })
  try {
    localStorage.setItem(BRUSHES_KEY, JSON.stringify(saved))
  } catch {
    /* kept for this session only */
  }
}

/** A brush from art (any outline: it is fitted to the brush's box), saved under a name (one of that name is
 *  replaced). Returns it, or null when the art has no area. */
export function saveBrush(name: string, kind: Brush['kind'], d: string, evenOdd = false): Brush | null {
  const n = name.trim()
  const art = n ? fitArt(d, kind, evenOdd) : ''
  if (!art) return null
  const b: Brush = { ...(kind === 'scatter' ? SCATTER_DEFAULTS : {}), kind, name: n, art }
  storeBrushes([...useBrushes.getState().saved.filter((x) => x.name !== n), b])
  return b
}

export function deleteBrush(name: string) {
  storeBrushes(useBrushes.getState().saved.filter((b) => b.name !== name))
}

// -- the outline ------------------------------------------------------------------------------------------------------

const r3 = (v: number) => +v.toFixed(3)

/** A seeded random number generator (mulberry32): the same seed gives the same copies. */
function random(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Stretch: the art bent along one contour. Its curves are cut into short straight pieces (at most a sample of the
 *  contour long, so they follow its bends) and each point is moved to its place along and across. */
function stretchAlong(b: Brush, sp: G.Spine, width: number, ws: G.WidthPoint[] | null): string {
  const L = sp.length
  // The art at its size along (and a nominal size across, for the flattening tolerance).
  const scaled = G.transformPath(b.art, { a: L, b: 0, c: 0, d: width, e: 0, f: 0 })
  const polys = G.flattenPath(scaled, Math.max(0.02, Math.min(0.25, width / 200)))
  const maxSeg = Math.max(sp.step, 1e-3)
  const out: string[] = []
  for (const poly of polys) {
    const pts = poly.pts
    if (pts.length < 2) continue
    const ring = poly.closed ? [...pts, pts[0]] : pts
    const cmds: string[] = []
    const put = (x: number, y: number) => {
      const u = b.flipAlong ? L - x : x
      const v = (b.flipAcross ? -y : y) / width
      const f = G.onSpine(sp, Math.max(0, Math.min(L, u)))
      const w = width * (ws ? G.widthAt(ws, u / L) : 1)
      // Art y down is to the right of the direction (the left one is (nx, ny)).
      cmds.push(`${r3(f.x - f.nx * v * w)} ${r3(f.y - f.ny * v * w)}`)
    }
    put(ring[0].x, ring[0].y)
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]
      const c = ring[i]
      const n = Math.max(1, Math.ceil(Math.abs(c.x - a.x) / maxSeg))
      for (let k = 1; k <= n; k++) put(a.x + ((c.x - a.x) * k) / n, a.y + ((c.y - a.y) * k) / n)
    }
    if (poly.closed) cmds.pop()
    out.push(`M${cmds.join(' L')}${poly.closed ? ' Z' : ''}`)
  }
  return out.join(' ')
}

/** Scatter: copies of the art along one contour. */
function scatterAlong(b: Brush, sp: G.Spine, width: number, ws: G.WidthPoint[] | null, index: number): string {
  const o = { ...SCATTER_DEFAULTS, ...b }
  const base = width * Math.max(0.01, o.size)
  const step = Math.max(base * Math.max(0.05, o.spacing), 0.25)
  const L = sp.length
  const count = Math.min(5000, sp.closed ? Math.max(1, Math.round(L / step)) : Math.floor(L / step) + 1)
  // An open contour: copies from end to end, evenly; a closed one: evenly round.
  const gap = sp.closed ? L / count : count > 1 ? Math.min(step, L / (count - 1)) : 0
  const start = sp.closed ? gap / 2 : count > 1 ? (L - gap * (count - 1)) / 2 : L / 2
  const rnd = random((o.seed ?? 1) * 7919 + index * 104729)
  const art = G.parse(b.art)
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    const s = start + gap * i
    const rs = rnd()
    const rr = rnd()
    const ro = rnd()
    const size = base * Math.max(0, 1 + o.sizeVary * (rs * 2 - 1)) * (ws ? G.widthAt(ws, s / L) : 1)
    if (!(size > 1e-6)) continue
    const f = G.onSpine(sp, s)
    const turn = (o.along ? Math.atan2(f.nx, -f.ny) : 0) + ((o.rotate * (rr * 2 - 1)) * Math.PI) / 180
    const off = o.scatter * width * (ro * 2 - 1)
    const cos = Math.cos(turn) * size
    const sin = Math.sin(turn) * size
    out.push(G.toPathData(G.transform(art, { a: cos, b: sin, c: -sin, d: cos, e: f.x + f.nx * off, f: f.y + f.ny * off })))
  }
  return out.join(' ')
}

/** A path's brushed stroke (path data `d` in its own units) as a filled outline (non-zero). */
export function brushOutline(d: string, b: Brush, width: number, ws: G.WidthPoint[] | null): string {
  if (!(width > 0) || !b.art) return ''
  const sps = G.spines(d, b.kind === 'stretch' ? Math.max(0.25, Math.min(2, width / 8)) : 0.5)
  return sps
    .map((sp, i) => (b.kind === 'stretch' ? stretchAlong(b, sp, width, ws) : scatterAlong(b, sp, width, ws, i)))
    .filter(Boolean)
    .join(' ')
}

/** How far a brushed stroke can reach off the path, in stroke widths (for the stroke's bounds). */
export function brushReach(b: Brush): number {
  if (b.kind === 'stretch') return 1
  const o = { ...SCATTER_DEFAULTS, ...b }
  return o.size * (1 + o.sizeVary) * Math.SQRT2 + 2 * o.scatter
}
