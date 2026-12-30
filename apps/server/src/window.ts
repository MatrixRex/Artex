/** Open the studio in its own app window (Chrome or Edge --app: no tabs or address bar). */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { HOME } from './paths.ts'

// Chrome first; Edge if Chrome is missing. ASSET_STUDIO_BROWSER overrides both.
const CANDIDATES = [
  process.env.ASSET_STUDIO_BROWSER,
  path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
  path.join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe'),
  path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
  path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
]

/** Where the window was when last seen: its normal (not maximized) bounds and whether it was maximized. */
export interface WindowBounds {
  x: number
  y: number
  w: number
  h: number
  max: boolean
}

const BOUNDS_FILE = path.join(HOME, 'window.json')

function loadBounds(): WindowBounds | null {
  try {
    const b = JSON.parse(fs.readFileSync(BOUNDS_FILE, 'utf8'))
    return [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w >= 400 && b.h >= 300 ? b : null
  } catch {
    return null
  }
}

/** The app window reports where it is (see useWindowBounds in the web app). */
export function saveBounds(b: Partial<WindowBounds>) {
  const cur = loadBounds()
  const next: WindowBounds = {
    x: Math.round(Number(b.x ?? cur?.x)), y: Math.round(Number(b.y ?? cur?.y)),
    w: Math.round(Number(b.w ?? cur?.w)), h: Math.round(Number(b.h ?? cur?.h)), max: !!b.max,
  }
  if (![next.x, next.y, next.w, next.h].every(Number.isFinite)) {
    // Maximized before any normal bounds were seen: remember only that.
    if (!next.max) return
    Object.assign(next, { x: 0, y: 0, w: 1600, h: 1000 })
  }
  fs.writeFileSync(BOUNDS_FILE, JSON.stringify(next))
}

export function openWindow(url: string) {
  if (process.env.ASSET_STUDIO_NO_WINDOW) return // tests
  // Tells the page it is the app window (so it reports its bounds; a dev tab does not).
  const u = new URL(url)
  u.searchParams.set('window', 'app')
  url = u.toString()
  const exe = CANDIDATES.find((p) => p && fs.existsSync(p))
  if (!exe) {
    // No Chromium browser: fall back to the default browser.
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref()
    return
  }
  // Its own browser profile per browser: separate window and taskbar icon, remembers size and notification
  // permission. No extensions, and Edge's sidebar / shopping / Copilot extras off when Edge is the fallback.
  const browser = /chrome\.exe$/i.test(exe) ? 'chrome' : 'edge'
  const profile = path.join(HOME, browser === 'chrome' ? '.window-chrome' : '.window')
  // Back where it was last time; maximized the first time.
  const b = loadBounds()
  const place = b ? [`--window-position=${b.x},${b.y}`, `--window-size=${b.w},${b.h}`, ...(b.max ? ['--start-maximized'] : [])] : ['--start-maximized']
  const args = [
    `--app=${url}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...place,
    '--disable-extensions', '--disable-component-extensions-with-background-pages', '--disable-sync',
  ]
  if (browser === 'edge') args.push('--disable-features=msEdgeSidebarV2,msHubApps,msShopping,msEdgeTranslate,msUndersideButton')
  spawn(exe, args, { detached: true, stdio: 'ignore' }).unref()
}
