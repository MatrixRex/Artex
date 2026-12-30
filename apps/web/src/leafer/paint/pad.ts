/** Painting off the board with the board's engine (gl.ts): Brush Studio's drawing pad, and the stroke each brush in
 *  the library shows. A pad is a layer the size of its canvas with the stroke buffers a stroke needs, painted the
 *  same way a card's layer is, then copied to the canvas. */
import { StrokePath, type BrushOptions, type InputPoint } from './brush'
import { grainTexture, shapeTexture } from './brushTextures'
import { clampRect, getEngine, unionRect, type Dab, type Rect, type Target } from './gl'
import { rgb } from './state'

export class Pad {
  private e = getEngine()
  private layer: Target
  private start: Target
  private strokeBuf: Target
  private ceil: Target
  private st: { color: [number, number, number]; erase: boolean; tip: WebGLTexture | null; grain: WebGLTexture | null; dirty: Rect | null } | null = null

  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.layer = this.e.target(w, h)
    this.start = this.e.target(w, h)
    this.strokeBuf = this.e.target(w, h)
    this.ceil = this.e.target(w, h)
  }

  dispose() {
    for (const t of [this.layer, this.start, this.strokeBuf, this.ceil]) this.e.drop(t)
  }

  clear() {
    this.e.clear(this.layer)
  }

  async begin(b: BrushOptions, erase = false) {
    const [tip, grain] = await Promise.all([shapeTexture(this.e, b), grainTexture(this.e, b)])
    this.e.copyInto(this.start, this.layer)
    this.e.clear(this.strokeBuf)
    this.e.clear(this.ceil)
    this.st = { color: rgb(b.color), erase, tip, grain, dirty: null }
  }

  dabs(list: Dab[]) {
    const st = this.st
    if (!st || !list.length) return
    let r: Rect | null = null
    for (const d of list) r = unionRect(r, this.e.stamp(this.strokeBuf, this.ceil, d, 'color', { color: st.color, tip: st.tip, grain: st.grain }))
    this.compose(r)
  }

  /** The stroke again from these dabs (the end taper). */
  replay(list: Dab[]) {
    const st = this.st
    if (!st) return
    this.e.clear(this.strokeBuf)
    this.e.clear(this.ceil)
    let r: Rect | null = st.dirty
    for (const d of list) r = unionRect(r, this.e.stamp(this.strokeBuf, this.ceil, d, 'color', { color: st.color, tip: st.tip, grain: st.grain }))
    this.compose(r)
  }

  private compose(r: Rect | null) {
    const st = this.st!
    const rect = r && clampRect(r, this.w, this.h)
    if (!rect) return
    this.e.composeStroke(this.layer, this.start, this.strokeBuf, this.ceil, rect, st.erase)
    st.dirty = unionRect(st.dirty, rect)
  }

  end() {
    this.st = null
  }

  /** Copy the pad onto a canvas the same size. */
  show(ctx: CanvasRenderingContext2D) {
    ctx.clearRect(0, 0, this.w, this.h)
    this.e.present(this.layer, { x: 0, y: 0, w: this.w, h: this.h }, ctx)
  }
}

/** A whole stroke on a pad: the points, the catch-up at the end and the end taper. */
export async function drawStroke(pad: Pad, b: BrushOptions, points: InputPoint[], seed = 7) {
  await pad.begin(b)
  const path = new StrokePath(b, seed)
  pad.dabs(points.flatMap((p) => path.to(p)))
  pad.dabs(path.finish())
  const tapered = path.tapered()
  if (tapered) pad.replay(tapered)
  pad.end()
}

/** The library's sample stroke: a wave across, pressing harder in the middle. */
function wave(w: number, h: number): InputPoint[] {
  const n = 90
  return Array.from({ length: n }, (_, i) => {
    const k = i / (n - 1)
    return { x: w * (0.08 + 0.84 * k), y: h / 2 + Math.sin(k * Math.PI * 2) * h * 0.2, pressure: 0.15 + 0.85 * Math.sin(Math.PI * k), t: i * 12 }
  })
}

const previews = new Map<string, Promise<string>>()
let queue: Promise<unknown> = Promise.resolve()
let shared: Pad | null = null

/** A picture of a brush's stroke (a data URL), w × h, drawn one at a time and kept by the brush's settings. */
export function strokePreview(b: BrushOptions, w: number, h: number): Promise<string> {
  // Thin brushes stay thin and big ones fit.
  const size = Math.max(h * 0.08, Math.min(b.size, h * 0.42))
  const brush: BrushOptions = { ...b, size, opacity: 1, streamline: 0, stabilize: 0 }
  const key = `${w}x${h}|${JSON.stringify({ ...brush, id: '', name: '', set: '', notes: undefined, changed: undefined })}`
  let p = previews.get(key)
  if (p) return p
  p = queue.then(async () => {
    if (!shared || shared.w !== w || shared.h !== h) {
      shared?.dispose()
      shared = new Pad(w, h)
    }
    shared.clear()
    await drawStroke(shared, brush, wave(w, h))
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    shared.show(c.getContext('2d')!)
    return c.toDataURL('image/png')
  })
  queue = p.catch(() => {})
  previews.set(key, p)
  p.catch(() => previews.delete(key))
  if (previews.size > 300) previews.delete(previews.keys().next().value!)
  return p
}
