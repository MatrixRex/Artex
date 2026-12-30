// Auto mode for the phase 0 gate: drives a scenario through the canvas's own APIs every frame for the whole run, the
// same motion on both canvases. It measures what the canvas costs under continuous motion. It does not measure input
// handling (that needs a real mouse: Record).
import { meter, type Result } from './meter'

/** What a canvas offers the auto runner. Screen coordinates are relative to the canvas element. */
export interface Driver {
  canvas: string
  n: () => number
  view: () => { w: number; h: number }
  fit: () => void
  zoom: () => number
  /** Pan by a screen-space delta. */
  pan: (dx: number, dy: number) => void
  /** Zoom to `z` keeping the page point under screen point (cx, cy) in place. */
  zoomAt: (z: number, cx: number, cy: number) => void
  /** Select the i-th card; returns its page position. */
  selectCard: (i: number) => { x: number; y: number } | null
  moveCardTo: (i: number, x: number, y: number) => void
  selectRange: (from: number, count: number) => void
  /** Move the selection by a page-space delta. */
  moveSelection: (dx: number, dy: number) => void
  clearSelection: () => void
  /** Leafer only: a soft 300 px brush stroke on a card; returns a function that adds points (0..1 across the card). */
  paint?: () => Promise<((u: number, v: number) => void) | null>
}

const frame = () => new Promise<number>((r) => requestAnimationFrame(r))

async function loop(seconds: number, step: (t: number, dt: number) => void) {
  const t0 = performance.now()
  let last = t0
  for (;;) {
    const now = await frame()
    const t = (now - t0) / 1000
    if (t >= seconds) return
    step(t, now - last)
    last = now
  }
}

export const AUTO = ['1', '2', '3', '4', '5', '7', '8']

export async function runAuto(d: Driver, id: string): Promise<Result | null> {
  const { w, h } = d.view()
  const meta = (scenario: string, note = '') => ({ canvas: d.canvas, n: d.n(), scenario, note: `auto, view ${Math.round(w)}×${Math.round(h)}${note ? '; ' + note : ''}` })
  d.clearSelection()
  d.fit()
  await frame()
  await frame()
  const fitZ = d.zoom()
  switch (id) {
    case '2': {
      meter.begin()
      let px = 0
      let py = 0
      await loop(10, (t) => {
        // Back and forth across about a screen width each second, drifting up and down.
        const x = Math.sin(t * Math.PI * 2) * w * 0.5
        const y = Math.sin(t * Math.PI) * h * 0.2
        d.pan(x - px, y - py)
        px = x
        py = y
      })
      return meter.end(meta('2 Fast pan'))
    }
    case '3': {
      // From fit down to one card filling the view and back, 5 times (log-space cosine).
      const deep = Math.max(fitZ * 2, Math.min(w, h) / 400)
      const A = Math.log(deep / fitZ)
      meter.begin()
      await loop(25, (t) => d.zoomAt(fitZ * Math.exp((A * (1 - Math.cos((t / 5) * Math.PI * 2))) / 2), w / 2, h / 2))
      return meter.end(meta('3 Zoom in/out ×5'))
    }
    case '4': {
      const i = Math.floor(d.n() / 2)
      const p = d.selectCard(i)
      if (!p) return null
      meter.begin()
      await loop(10, (t) => d.moveCardTo(i, p.x + Math.cos(t * 3) * 600 - 600, p.y + Math.sin(t * 3) * 400))
      d.moveCardTo(i, p.x, p.y)
      return meter.end(meta('4 Drag one card'))
    }
    case '5': {
      const t0 = performance.now()
      d.selectRange(0, Math.min(300, d.n()))
      const selectMs = Math.round(performance.now() - t0)
      await frame()
      meter.begin()
      let px = 0
      let py = 0
      await loop(20, (t) => {
        const x = Math.cos(t * 2) * 500 - 500
        const y = Math.sin(t * 2) * 300
        d.moveSelection(x - px, y - py)
        px = x
        py = y
      })
      d.moveSelection(-px, -py)
      const r = meter.end(meta('5 Marquee 300 + drag', `select ${selectMs} ms`))
      d.clearSelection()
      return r
    }
    case '7': {
      if (!d.paint) return null
      const add = await d.paint()
      if (!add) return null
      meter.begin()
      await loop(10, (t) => add(0.5 + 0.35 * Math.sin(t * 2.3), 0.5 + 0.35 * Math.sin(t * 3.1)))
      return meter.end(meta('7 Paint 300px soft'))
    }
    case '8': {
      meter.begin()
      let px = 0
      await loop(70, (t) => {
        if (t < 60) return
        const x = Math.sin(t * Math.PI * 2) * w * 0.5
        d.pan(x - px, 0)
        px = x
      })
      return meter.end(meta('8 Idle 60 s, then pan'))
    }
  }
  return null
}
