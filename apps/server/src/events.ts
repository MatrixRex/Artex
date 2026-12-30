import type { ServerEvent } from '@studio/core'

type Listener = (e: ServerEvent) => void
const listeners = new Set<Listener>()

/** In-process event bus; the WebSocket hub forwards every event to the open windows. */
export const events = {
  on(l: Listener) {
    listeners.add(l)
    return () => void listeners.delete(l)
  },
  emit(e: ServerEvent) {
    for (const l of listeners) {
      try {
        l(e)
      } catch (err) {
        console.error('[events]', err)
      }
    }
  },
}
