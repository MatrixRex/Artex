/** The brush engine after Procreate's (docs/brush-engine.md): pointer points in, dabs out. A brush is a shape (the
 *  stamp) and a grain (the texture in it) laid along a stroke path. The path is stabilised (an average of the last
 *  points, then StreamLine's pulled string, which catches up when the stroke ends) and walked in steps of a part of the
 *  dab's own size. Each dab's size, opacity and flow follow pen pressure, tilt and speed, the taper at the start (the end
 *  taper is put on when the pen lifts: finish() hands back every dab of the stroke with its tail thinned) and the fall
 *  off along the stroke; its angle follows the stroke, the pen or a random turn; Count stamps it several times. Random
 *  values are seeded per stroke, so a stroke is the same each time it is replayed. */
import type { Dab } from './gl'

export interface InputPoint {
  x: number
  y: number
  /** 0..1 (1 for a mouse). */
  pressure: number
  /** When, in ms (for speed). */
  t?: number
  /** The pen's lean: 0 upright .. 1 flat, and the direction it leans to (radians). */
  tilt?: number
  azimuth?: number
}

/** A point at x, y with the pen's pressure and lean from its pointer event (a mouse presses fully and stands upright). */
export function penPoint(x: number, y: number, e: { pressure?: number; pointerType?: string }, native?: PointerEvent): InputPoint {
  const pen = e.pointerType === 'pen'
  const out: InputPoint = { x, y, pressure: pen && e.pressure ? e.pressure : 1, t: native?.timeStamp }
  if (!pen || !native) return out
  const n = native as PointerEvent & { altitudeAngle?: number; azimuthAngle?: number }
  if (n.altitudeAngle !== undefined && n.azimuthAngle !== undefined) {
    out.tilt = Math.max(0, Math.min(1, 1 - n.altitudeAngle / (Math.PI / 2)))
    out.azimuth = n.azimuthAngle
  } else if (n.tiltX || n.tiltY) {
    const tx = Math.tan((n.tiltX * Math.PI) / 180)
    const ty = Math.tan((n.tiltY * Math.PI) / 180)
    out.tilt = Math.atan(Math.hypot(tx, ty)) / (Math.PI / 2)
    out.azimuth = Math.atan2(ty, tx)
  }
  return out
}

export type GrainMode = 'moving' | 'texture'

/** A brush as the library keeps it. Amounts are 0..1 unless said otherwise. */
export interface Brush {
  id: string
  name: string
  /** The library set it is listed under. */
  set: string
  /** An imported brush: where it came from. */
  source?: 'procreate' | 'photoshop'
  /** What an import could not carry over. */
  notes?: string[]
  /** A built-in brush changed here (Reset puts it back). */
  changed?: boolean

  // Stroke path
  /** Distance between dabs, as a part of their size. */
  spacing: number
  /** How far dabs stray across the stroke, in sizes. */
  jitter: number
  /** The stroke fades out along its length (more: sooner). */
  falloff: number

  // Stabilisation
  /** The pulled string: how far the brush trails the pointer. */
  streamline: number
  /** An average of the last points (more: steadier, and more lag). */
  stabilize: number

  // Taper (lengths: 0..1 of TAPER_SIZES brush sizes)
  taperStart: number
  taperEnd: number
  /** How thin the tips get (1: to nothing). */
  taperSize: number
  /** How faint the tips get. */
  taperOpacity: number

  // Shape
  /** 'round' (drawn, with hardness), a built-in shape (brushImages.ts) or 'file:<name>' (an imported image). */
  shape: string
  shapeInvert: boolean
  /** The round shape's edge: 0 soft .. 1 hard. */
  hardness: number
  /** Squash (1 round). */
  roundness: number
  /** Turn of the shape (radians). */
  angle: number
  /** -1..1: 0 the shape keeps its angle, 1 it turns with the stroke, -1 against it. */
  rotation: number
  /** A random turn per dab (1: any angle). */
  scatter: number
  /** Stamps per dab (1..16), and how much fewer it may randomly be. */
  count: number
  countJitter: number
  /** A random angle for each stroke. */
  randomize: boolean
  /** The shape turns with the direction the pen leans. */
  azimuth: boolean
  /** Random flips. */
  flipX: boolean
  flipY: boolean

  // Grain
  /** null: none; a built-in grain (brushImages.ts) or 'file:<name>'. */
  grain: string | null
  /** moving: rolls with the brush; texture: fixed to the picture. */
  grainMode: GrainMode
  /** The grain's size: 1 its image at full size. */
  grainScale: number
  /** Moving: 0 the grain keeps its scale, 1 it scales with the brush. */
  grainZoom: number
  /** Moving: how far the grain rolls with the brush (1: it is part of the stamp). */
  grainMovement: number
  /** -1..1, moving: the grain turns with the stroke. */
  grainRotation: number
  grainDepth: number
  grainDepthJitter: number
  /** A random grain position for each stroke. */
  grainOffsetJitter: boolean
  /** -1..1 */
  grainBrightness: number
  grainContrast: number
  grainInvert: boolean

  // Dynamics
  /** -1..1: fast strokes thinner (or, below 0, thicker) and fainter. */
  speedSize: number
  speedOpacity: number
  /** Random size and opacity per dab. */
  jitterSize: number
  jitterOpacity: number

  // Pen
  pressureSize: number
  pressureOpacity: number
  pressureFlow: number
  tiltSize: number
  tiltOpacity: number

  // Properties
  /** Diameter in image pixels (the bar's size). */
  size: number
  /** The most one stroke covers (the bar's opacity). */
  opacity: number
  /** How much one dab adds: below 1 a stroke builds up where dabs overlap (airbrush). */
  flow: number
  /** The smallest size and opacity pressure goes to (parts of the full ones). */
  minSize: number
  minOpacity: number
}

/** A brush ready to paint: its settings, with the size and opacity from the bar, and the colour. */
export type BrushOptions = Brush & { color: string }

/** The settings of a brush (not who it is). */
export type BrushStyle = Omit<Brush, 'id' | 'name' | 'set' | 'source' | 'notes' | 'changed'>

/** A taper of 1 is this many brush sizes long. */
export const TAPER_SIZES = 12
/** Built-in and imported grains are this many pixels square (a grain scale of 1). */
export const GRAIN_PX = 512

/** Every setting at its plain value: a round, hard-edged pen with pressure on its size. */
export const BASE_STYLE: BrushStyle = {
  spacing: 0.08, jitter: 0, falloff: 0,
  streamline: 0.3, stabilize: 0,
  taperStart: 0, taperEnd: 0, taperSize: 1, taperOpacity: 0,
  shape: 'round', shapeInvert: false, hardness: 0.9, roundness: 1, angle: 0, rotation: 0, scatter: 0, count: 1, countJitter: 0,
  randomize: false, azimuth: false, flipX: false, flipY: false,
  grain: null, grainMode: 'texture', grainScale: 1, grainZoom: 0, grainMovement: 1, grainRotation: 0, grainDepth: 1, grainDepthJitter: 0,
  grainOffsetJitter: false, grainBrightness: 0, grainContrast: 0, grainInvert: false,
  speedSize: 0, speedOpacity: 0, jitterSize: 0, jitterOpacity: 0,
  pressureSize: 1, pressureOpacity: 0, pressureFlow: 0, tiltSize: 0, tiltOpacity: 0,
  size: 24, opacity: 1, flow: 1, minSize: 0.03, minOpacity: 0,
}

/** A small seeded random (mulberry32), so a stroke's jitter is the same each time it is replayed. */
export function random(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const lerp = (a: number, b: number, k: number) => a + (b - a) * k
/** Tapers ease in, so a tip is pointed rather than a straight wedge. */
const ease = (k: number) => 1 - (1 - k) * (1 - k)

/** A point of the walked path: the input, how far along the stroke it is and which way it goes. */
interface PathPoint extends InputPoint {
  dist: number
}

export class StrokePath {
  private rand: () => number
  /** The last points, for the stabilising average. */
  private window: InputPoint[] = []
  /** The pointer as it came, and the brush (it trails the pointer). */
  private raw: InputPoint | null = null
  private brush: InputPoint | null = null
  /** The last point walked to. */
  private last: PathPoint | null = null
  /** The first dab waits for the stroke's direction when the shape turns with it. */
  private pending: PathPoint | null = null
  /** Distance travelled since the last dab, and along the stroke. */
  private carry = 0
  private dist = 0
  /** Which way the stroke goes (radians) and how fast (image px per ms, smoothed). */
  private dir = 0
  private speed = 0
  /** Per stroke: a random start angle and grain position. */
  private turn = 0
  private grainAt: { x: number; y: number }
  /** Every dab so far with its size and opacity before the end taper (kept when the brush has one). */
  private made: { dab: Dab; dist: number; radius: number; ceiling: number }[] = []

  constructor(
    private o: BrushOptions,
    seed = 1,
  ) {
    this.rand = random(seed)
    this.turn = o.randomize ? this.rand() * Math.PI * 2 : 0
    this.grainAt = o.grainOffsetJitter ? { x: this.rand() * GRAIN_PX * 4, y: this.rand() * GRAIN_PX * 4 } : { x: 0, y: 0 }
  }

  /** The size factor from pressure, tilt and speed at a point. */
  private sizeK(p: InputPoint) {
    const o = this.o
    const pr = clamp01(p.pressure)
    let k = 1 - o.pressureSize * (1 - lerp(o.minSize, 1, pr))
    if (o.tiltSize && p.tilt) k *= 1 + o.tiltSize * p.tilt * 2
    if (o.speedSize) k *= Math.max(0.05, 1 - o.speedSize * Math.min(1, this.speed / 4))
    return Math.max(0.01, k)
  }

  /** The start taper at a distance along the stroke: the size and opacity factors. */
  private taper(dist: number, len: number): [number, number] {
    if (len <= 0 || dist >= len) return [1, 1]
    const e = ease(dist / len)
    return [1 - this.o.taperSize * (1 - e), 1 - this.o.taperOpacity * (1 - e)]
  }

  /** The dabs at a point of the path (Count of them). */
  private dabs(p: PathPoint): Dab[] {
    const o = this.o
    const r = this.rand
    const pr = clamp01(p.pressure)
    const [ts, to] = this.taper(p.dist, o.taperStart * TAPER_SIZES * o.size)
    let size = o.size * this.sizeK(p) * ts
    let ceiling = o.opacity * (1 - o.pressureOpacity * (1 - lerp(o.minOpacity, 1, pr))) * to
    if (o.tiltOpacity && p.tilt) ceiling *= 1 - o.tiltOpacity * p.tilt
    if (o.speedOpacity) ceiling *= clamp01(1 - o.speedOpacity * Math.min(1, this.speed / 4))
    if (o.falloff > 0) ceiling *= Math.max(0, 1 - p.dist / (o.size * (1 + 80 * (1 - o.falloff) ** 2)))
    const flow = o.flow * (1 - o.pressureFlow * (1 - pr))
    const n = Math.max(1, Math.round(o.count - (o.countJitter ? o.countJitter * (o.count - 1) * r() : 0)))
    const out: Dab[] = []
    for (let i = 0; i < n; i++) {
      let s = size
      if (o.jitterSize) s *= 1 - o.jitterSize * r()
      let c = ceiling
      if (o.jitterOpacity) c *= 1 - o.jitterOpacity * r()
      if (c <= 0) continue
      let x = p.x
      let y = p.y
      if (o.jitter) {
        // Across the stroke, by up to `jitter` sizes (and a little along it, so copies don't line up).
        const j = (r() * 2 - 1) * o.jitter * o.size
        const a = (r() * 2 - 1) * 0.25 * o.jitter * o.size
        x += -Math.sin(this.dir) * j + Math.cos(this.dir) * a
        y += Math.cos(this.dir) * j + Math.sin(this.dir) * a
      }
      let angle = o.angle + this.turn + o.rotation * this.dir
      if (o.azimuth && p.azimuth !== undefined) angle += p.azimuth
      if (o.scatter) angle += (r() * 2 - 1) * Math.PI * o.scatter
      const d: Dab = {
        x, y, radius: Math.max(0.5, s / 2), hardness: o.hardness, flow, ceiling: c, angle, roundness: o.roundness,
        flipX: o.flipX && r() < 0.5, flipY: o.flipY && r() < 0.5,
      }
      if (o.grain) {
        const moving = o.grainMode === 'moving'
        const tile = o.grainScale * (moving ? lerp(GRAIN_PX, s * 2, o.grainZoom) : GRAIN_PX)
        const m = moving ? o.grainMovement : 0
        d.grain = {
          x: x * m + this.grainAt.x, y: y * m + this.grainAt.y, angle: moving ? o.grainRotation * this.dir : 0, tile: Math.max(1, tile),
          depth: o.grainDepth * (1 - o.grainDepthJitter * r()), fixed: !moving,
        }
      }
      out.push(d)
    }
    if (o.taperEnd > 0) for (const d of out) this.made.push({ dab: d, dist: p.dist, radius: d.radius, ceiling: d.ceiling })
    return out
  }

  /** The diameter the next dab will have about here (for spacing). */
  private sizeAt(p: PathPoint) {
    return this.o.size * this.sizeK(p) * this.taper(p.dist, this.o.taperStart * TAPER_SIZES * this.o.size)[0]
  }

  /** The dabs from the last point to `p` (the first point is a dab of its own). */
  private walk(p: InputPoint): Dab[] {
    const last = this.last
    if (!last) {
      this.last = { ...p, dist: 0 }
      // A shape that turns with the stroke waits for its direction.
      if (this.o.rotation) {
        this.pending = this.last
        return []
      }
      return this.dabs(this.last)
    }
    const dx = p.x - last.x
    const dy = p.y - last.y
    const len = Math.hypot(dx, dy)
    if (!len) return []
    this.dir = Math.atan2(dy, dx)
    if (p.t !== undefined && last.t !== undefined && p.t > last.t) this.speed = lerp(this.speed, len / (p.t - last.t), 0.3)
    const out: Dab[] = []
    if (this.pending) {
      out.push(...this.dabs(this.pending))
      this.pending = null
    }
    const at = (k: number): PathPoint => ({
      x: last.x + dx * k, y: last.y + dy * k, pressure: lerp(last.pressure, p.pressure, k), dist: this.dist + len * k,
      tilt: p.tilt === undefined ? undefined : lerp(last.tilt ?? p.tilt, p.tilt, k), azimuth: p.azimuth,
    })
    let pos = 0
    let carry = this.carry
    while (true) {
      const step = Math.max(0.5, this.sizeAt(at(pos / len)) * this.o.spacing)
      if (pos + step - carry > len) break
      pos += Math.max(0, step - carry)
      carry = 0
      out.push(...this.dabs(at(pos / len)))
    }
    this.carry = carry + (len - pos)
    this.dist += len
    this.last = { ...p, dist: this.dist }
    return out
  }

  /** The stabilised point: the average of the last few. */
  private steady(p: InputPoint): InputPoint {
    const n = Math.round(1 + this.o.stabilize * 24)
    if (n <= 1) return p
    this.window.push(p)
    if (this.window.length > n) this.window.shift()
    let x = 0
    let y = 0
    for (const q of this.window) {
      x += q.x
      y += q.y
    }
    return { ...p, x: x / this.window.length, y: y / this.window.length }
  }

  /** The dabs for a new pointer point (the brush trails it by the stabilisation). */
  to(p: InputPoint): Dab[] {
    this.raw = p
    const q = this.steady(p)
    const s = this.o.streamline
    if (!this.brush || s <= 0) {
      this.brush = q
      return this.walk(q)
    }
    // A pulled string: the brush moves only once the pointer is further than the string's length, then by the rest.
    const b = this.brush
    const len = s * (8 + this.o.size * 0.6)
    const d = Math.hypot(q.x - b.x, q.y - b.y)
    if (d <= len) {
      this.brush = { ...q, x: b.x, y: b.y }
      return []
    }
    const k = (d - len) / d
    this.brush = { ...q, x: b.x + (q.x - b.x) * k, y: b.y + (q.y - b.y) * k }
    return this.walk(this.brush)
  }

  /** At the end of the stroke: the brush catches up with the pointer. */
  finish(): Dab[] {
    const out: Dab[] = []
    if (this.raw && this.brush && (this.raw.x !== this.brush.x || this.raw.y !== this.brush.y)) {
      this.brush = this.raw
      out.push(...this.walk(this.raw))
    }
    if (this.pending) {
      out.push(...this.dabs(this.pending))
      this.pending = null
    }
    return out
  }

  /** With an end taper: every dab of the stroke, its tail thinned and faded (paint them again in place of the
   *  stroke's); null when the brush has none. Call after finish(). */
  tapered(): Dab[] | null {
    const o = this.o
    if (o.taperEnd <= 0 || !this.made.length) return null
    const total = this.dist
    // A short stroke tapers over at most its last half.
    const len = Math.min(o.taperEnd * TAPER_SIZES * o.size, total * 0.5)
    if (len <= 0) return null
    return this.made.map((m) => {
      const left = total - m.dist
      if (left >= len) return m.dab
      const e = ease(Math.max(0, left) / len)
      return { ...m.dab, radius: Math.max(0.5, m.radius * (1 - o.taperSize * (1 - e))), ceiling: m.ceiling * (1 - o.taperOpacity * (1 - e)) }
    })
  }
}
