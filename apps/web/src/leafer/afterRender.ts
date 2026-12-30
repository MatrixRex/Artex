/** DOM over the board that follows the camera: measured right after each board render, in the same animation frame,
 *  with its React updates committed before the browser paints. Measured a frame later (or left to React's normal
 *  scheduling), labels and handles trail the canvas while panning, as if on a separate layer. */
import { flushSync } from 'react-dom'
import { RenderEvent, type App } from 'leafer-editor'

/** Run `fn` now and after every render of the board; returns the unsubscribe. */
export function afterRender(app: App, fn: () => void): () => void {
  const id = app.tree.on_(RenderEvent.END, () => flushSync(fn))
  fn()
  return () => app.tree.off_(id)
}
