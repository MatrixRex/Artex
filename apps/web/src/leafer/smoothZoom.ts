/** Eased zoom for the Leafer board. Leafer zooms in one jump per wheel event (up to 2x for a mouse notch); here
 *  Ctrl/Cmd+wheel (and a trackpad pinch, which arrives as one) adds to a target and the board eases to it over a few
 *  frames, keeping the point under the pointer still. zoomBy (Ctrl+= / Ctrl+-) eases the same way about the middle.
 *  The steps go through interaction.zoom, so the usual zoom events fire and the zoom limits hold. */
import type { App, IZoomEvent } from 'leafer-editor'

type WheelData = IZoomEvent & { deltaX: number; deltaY: number; origin?: WheelEvent }
type WithWheel = { wheel(data: WheelData): void }

/** Scale per pixel of wheel delta: a mouse notch (~100 px) is ~1.28x; a pinch's small fractional deltas count more. */
const MOUSE_RATE = 0.0025
const PINCH_RATE = 0.01
/** Time constant of the ease, in ms. */
const EASE = 60

export function smoothZoom(app: App) {
  const it = app.interaction as unknown as WithWheel & { zoom(data: IZoomEvent): void }
  const wheel = it.wheel.bind(it)
  const limits = () => {
    const z = (app.tree.config as { zoom?: { min?: number; max?: number } }).zoom
    return { min: z?.min ?? 0.01, max: z?.max ?? 256 }
  }
  // The scale still to apply (relative to now), and where (a wheel event's data, in the app's own coordinates).
  let pending = 1
  let at: IZoomEvent | null = null
  let raf = 0
  let last = 0

  const step = (t: number) => {
    const dt = Math.min(50, last ? t - last : 16)
    last = t
    const done = Math.abs(Math.log(pending)) < 0.002
    const k = done ? pending : Math.pow(pending, 1 - Math.exp(-dt / EASE))
    pending /= k
    if (at) it.zoom({ ...at, scale: k })
    if (done) {
      pending = 1
      raf = last = 0
    } else raf = requestAnimationFrame(step)
  }

  const add = (k: number, point: IZoomEvent) => {
    // Never aim past the limits, so turning back answers at once.
    const s = app.tree.zoomLayer.scaleX || 1
    const { min, max } = limits()
    pending = Math.min(max, Math.max(min, s * pending * k)) / s
    at = point
    if (!raf) raf = requestAnimationFrame(step)
  }

  it.wheel = (data: WheelData) => {
    if (data.shiftKey || !(data.ctrlKey || data.metaKey)) return wheel(data)
    let delta = data.deltaY || data.deltaX
    const mode = data.origin?.deltaMode ?? 0
    if (mode === 1) delta *= 33 // lines
    else if (mode === 2) delta *= 100 // pages
    const rate = Number.isInteger(delta) && Math.abs(delta) >= 4 ? MOUSE_RATE : PINCH_RATE
    add(Math.exp(-Math.max(-150, Math.min(150, delta)) * rate), data)
  }

  return {
    /** Zoom by a factor about the middle of the view. */
    zoomBy(k: number) {
      const { width: w, height: h } = app.tree.canvas.bounds
      add(k, { x: w / 2, y: h / 2 } as IZoomEvent)
    },
    /** Stop any ease in progress (before a camera jump). */
    stop() {
      cancelAnimationFrame(raf)
      pending = 1
      raf = last = 0
    },
    dispose() {
      this.stop()
      it.wheel = wheel
    },
  }
}

export type SmoothZoom = ReturnType<typeof smoothZoom>
