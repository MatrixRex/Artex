/** Artex entry point.
 *
 *   node dist/server.mjs          serve on 127.0.0.1:5360 (pnpm dev runs this with tsx watch)
 *   node dist/server.mjs --app    desktop-shortcut mode: a small supervisor that opens the app window, reuses a
 *                                 running studio, and runs the server as a child process. When a new build of the
 *                                 server lands it restarts the child as soon as no jobs are running (the window stays
 *                                 open and reconnects); the window itself reloads for new builds of the interface.
 *                                 Everything exits once the window is closed and no jobs are left.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { format } from 'node:util'
import { DEFAULT_PORT, HOME } from './paths.ts'
import { openWindow } from './window.ts'

const args = process.argv.slice(2)
const appMode = args.includes('--app')
const isChild = args.includes('--child')
const port = Number(args[args.indexOf('--port') + 1]) || DEFAULT_PORT
const url = `http://127.0.0.1:${port}/`
/** A project to open (a double-clicked .artex file or project.artex): `--open <path>`. */
const openArg = args.includes('--open') ? args[args.indexOf('--open') + 1] : ''

// Shortcut mode has no console: keep a log in the library folder.
if (appMode) {
  fs.mkdirSync(HOME, { recursive: true })
  const log = fs.createWriteStream(path.join(HOME, 'server.log'), { flags: 'a' })
  const who = isChild ? '' : '[launcher] '
  for (const level of ['log', 'error', 'warn'] as const) {
    console[level] = (...a: unknown[]) => log.write(`${new Date().toISOString()} ${who}${format(...a)}\n`)
  }
}

async function health(): Promise<{ app?: string; idle?: boolean } | null> {
  try {
    const r = await fetch(`${url}api/health`, { signal: AbortSignal.timeout(1500) })
    return r.ok ? ((await r.json()) as { app?: string; idle?: boolean }) : null
  } catch {
    return null
  }
}

if (!appMode || isChild) {
  const { startServer } = await import('./serve.ts')
  startServer({ port, autoExit: appMode })
} else {
  await supervise()
}

/** Open the --open project in the running studio; the window URL to show it in, or '' when a window already has it. */
async function openRequested(): Promise<string> {
  if (!openArg) return url
  try {
    const r = await fetch(`${url}api/projects/open-path`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio': '1' },
      body: JSON.stringify({ path: openArg, show: true }),
    })
    const data = (await r.json()) as { id?: string; shown?: boolean; error?: string }
    if (!r.ok || !data.id) {
      console.log(`Couldn't open ${openArg}: ${data.error ?? r.status}`)
      return url
    }
    return data.shown ? '' : `${url}#p=${encodeURIComponent(data.id)}`
  } catch (e) {
    console.log(`Couldn't open ${openArg}: ${(e as Error).message}`)
    return url
  }
}

async function supervise() {
  if ((await health())?.app === 'asset-studio') {
    const at = await openRequested()
    if (at) openWindow(at)
    process.exit(0)
  }
  const script = process.argv[1]
  let child: ChildProcess | null = null
  let restarting = false
  let windowOpen = false
  let updateWaiting = false

  const start = () => {
    child = spawn(process.execPath, [...process.execArgv, script, '--app', '--child', '--port', String(port)], { stdio: 'ignore', windowsHide: true })
    child.on('exit', (code) => {
      if (restarting) {
        restarting = false
        console.log('Server restarted with the new build')
        start()
      } else {
        // The server stopped by itself (window closed, nothing running) or crashed: done.
        process.exit(code ?? 0)
      }
    })
  }
  start()

  // Open the window once the server answers.
  for (let i = 0; i < 60 && !windowOpen; i++) {
    if ((await health())?.app === 'asset-studio') {
      openWindow((await openRequested()) || url)
      windowOpen = true
    } else await new Promise((r) => setTimeout(r, 250))
  }

  // A new server build: restart the server when no jobs are running.
  fs.watchFile(script, { interval: 2000 }, (cur, prev) => {
    if (cur.mtimeMs !== prev.mtimeMs) {
      updateWaiting = true
      console.log('New server build found: restarting when no jobs are running')
    }
  })
  setInterval(async () => {
    if (!updateWaiting || restarting || !child) return
    const h = await health()
    if (h && h.idle === false) return
    updateWaiting = false
    restarting = true
    child.kill()
  }, 3000)
}
