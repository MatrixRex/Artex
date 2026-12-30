// Performance meter for the phase 0 gate (docs/leafer-migration.md). Canvas-agnostic: the tldraw app and the Leafer
// page both use it, so their numbers are comparable.
// Live: frame times (requestAnimationFrame deltas) over the last 2 s, long tasks, JS heap.
// Recording: one scenario run; frame times, long tasks, input-to-frame delay (pointer/wheel event to the next frame)
// and heap before/after.

export interface Result {
  canvas: string
  n: number
  scenario: string
  seconds: number
  frames: number
  p50: number
  p95: number
  max: number
  longTasks: number
  longMax: number
  inputP95: number
  heapStart: number
  heapEnd: number
  note: string
}

const heapMB = () => {
  const m = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
  return m ? Math.round(m.usedJSHeapSize / 1e6) : NaN
}

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : NaN)

interface Recording {
  t0: number
  deltas: number[]
  longs: number[]
  inputs: number[]
  heap0: number
}

class Meter {
  /** [time, delta] of recent frames. */
  private recent: [number, number][] = []
  private last = 0
  private longRecent: [number, number][] = []
  private rec: Recording | null = null
  /** Input event times waiting for the next frame. */
  private pendingInput: number[] = []
  private running = false
  /** Milestones since navigation start (ms): board loaded, first render, visible images drawn. */
  readonly milestones = new Map<string, number>()

  start() {
    if (this.running) return
    this.running = true
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          this.longRecent.push([e.startTime, e.duration])
          this.rec?.longs.push(e.duration)
        }
      }).observe({ type: 'longtask', buffered: false })
    } catch {
      /* long tasks unsupported */
    }
    const onInput = (e: Event) => this.rec && this.pendingInput.push(e.timeStamp)
    for (const t of ['pointermove', 'wheel', 'pointerdown']) addEventListener(t, onInput, { capture: true, passive: true })
    const tick = (t: number) => {
      if (this.last) {
        const d = t - this.last
        this.recent.push([t, d])
        if (this.rec) {
          this.rec.deltas.push(d)
          for (const i of this.pendingInput) this.rec.inputs.push(t - i)
        }
      }
      this.pendingInput.length = 0
      this.last = t
      while (this.recent.length && this.recent[0][0] < t - 2000) this.recent.shift()
      while (this.longRecent.length && this.longRecent[0][0] < t - 2000) this.longRecent.shift()
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }

  live() {
    const d = this.recent.map((r) => r[1]).sort((a, b) => a - b)
    return { p50: pct(d, 0.5), p95: pct(d, 0.95), max: d[d.length - 1] ?? NaN, fps: d.length / 2, longTasks: this.longRecent.length, heap: heapMB() }
  }

  get recording() {
    return !!this.rec
  }

  begin() {
    this.rec = { t0: performance.now(), deltas: [], longs: [], inputs: [], heap0: heapMB() }
  }

  end(meta: { canvas: string; n: number; scenario: string; note?: string }): Result | null {
    const r = this.rec
    this.rec = null
    if (!r) return null
    const d = [...r.deltas].sort((a, b) => a - b)
    const inputs = [...r.inputs].sort((a, b) => a - b)
    // Frames over a second with no long task to explain them: the browser stopped drawing (window covered or
    // minimised), so the numbers say nothing about the canvas.
    const stalls = r.deltas.filter((x) => x > 1000).length
    const throttled = stalls > 0 && r.longs.filter((x) => x > 900).length < stalls
    return {
      ...meta,
      note: [throttled ? 'INVALID: window was hidden or covered' : '', meta.note ?? ''].filter(Boolean).join('; '),
      seconds: Math.round((performance.now() - r.t0) / 100) / 10,
      frames: d.length,
      p50: pct(d, 0.5),
      p95: pct(d, 0.95),
      max: d[d.length - 1] ?? NaN,
      longTasks: r.longs.length,
      longMax: Math.max(0, ...r.longs),
      inputP95: pct(inputs, 0.95),
      heapStart: r.heap0,
      heapEnd: heapMB(),
    }
  }

  /** Record a milestone once (the first time it happens). */
  milestone(name: string, at = performance.now()) {
    if (!this.milestones.has(name)) this.milestones.set(name, Math.round(at))
  }
}

export const meter = new Meter()

export const perfMode = new URLSearchParams(location.search).has('perf')

/** Call `check` every 100 ms until it is true (or 60 s pass), then record the milestone. */
export function milestoneWhen(name: string, check: () => boolean) {
  const t0 = performance.now()
  const poll = () => {
    if (check()) meter.milestone(name)
    else if (performance.now() - t0 < 60000) setTimeout(poll, 100)
  }
  poll()
}
