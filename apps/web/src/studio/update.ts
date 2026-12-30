/** A new build of the interface was installed (pnpm build): reload the window by itself.
 *
 * The server says "build" when the window connects and whenever index.html changes on disk. The window compares the
 * script index.html now points to with the one it is running, so it knows it is out of date even when it connected
 * after the build. It waits while you type, drag or have a dialog open (prompt drafts are saved, so a reload loses
 * nothing).
 */
import { serverEvents } from '../lib/events'
import { boardView } from './boardView'

const QUIET_MS = 4000
let lastKey = 0
let pending = false

const running = () => (document.querySelector('script[type=module][src]') as HTMLScriptElement | null)?.src ?? ''

async function onDisk() {
  const html = await (await fetch('./', { cache: 'no-store' })).text()
  const src = new DOMParser().parseFromString(html, 'text/html').querySelector('script[type=module][src]')?.getAttribute('src')
  return src ? new URL(src, location.href).href : ''
}

function tryReload() {
  const typing = Date.now() - lastKey < QUIET_MS
  const busy = boardView()?.isInteracting()
  const dialog = document.querySelector('.fixed.inset-0')
  if (typing || busy || dialog) return void setTimeout(tryReload, 2000)
  sessionStorage.setItem('studio.updated', '1')
  location.reload()
}

async function check() {
  if (pending) return
  try {
    const disk = await onDisk()
    if (!disk || disk === running()) return
    pending = true
    tryReload()
  } catch {
    /* server restarting: the next "build" message checks again */
  }
}

export function watchForUpdates() {
  if (import.meta.env.DEV) return // Vite reloads by itself
  addEventListener('keydown', () => (lastKey = Date.now()), true)
  serverEvents.on((e) => {
    if (e.type === 'build') void check()
  })
}

/** Shown once after the reload. */
export function takeUpdatedFlag() {
  const v = sessionStorage.getItem('studio.updated') === '1'
  sessionStorage.removeItem('studio.updated')
  return v
}
