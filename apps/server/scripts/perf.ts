// Phase 0 perf gate: start a studio server on the perf library (port 5371) and Vite pointed at it, then open an app
// window (like the installed Artex window) on the links page. Ctrl+C stops both.
//
//   pnpm perf          (run pnpm perf:seed once first)
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'

process.env.ASSET_STUDIO_HOME ||= path.join(os.homedir(), 'AssetStudioPerf')
process.env.ASSET_STUDIO_PORT = '5371'
const here = path.dirname(fileURLToPath(import.meta.url))
const server = path.resolve(here, '..')
const web = path.resolve(here, '../../web')
const WEB = 'http://localhost:5173'

const children: ChildProcess[] = []
const run = (cwd: string, args: string[], env: Record<string, string>) => {
  const c = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: 'inherit' })
  children.push(c)
  return c
}
const stop = () => {
  for (const c of children) c.kill()
  process.exit()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

run(server, [path.join(server, 'node_modules/tsx/dist/cli.mjs'), '--disable-warning=ExperimentalWarning', 'src/main.ts'], {})
run(web, [path.join(web, 'node_modules/vite/bin/vite.js')], { STUDIO_API: 'http://127.0.0.1:5371' })

async function up(url: string) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return true
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  return false
}

if ((await up(`${WEB}/api/projects`)) && (await up(`${WEB}/perf.html`))) {
  // ASSET_STUDIO_NO_WINDOW=1 skips the window (openWindow checks it).
  const { openWindow } = await import('../src/window.ts')
  openWindow(`${WEB}/perf.html`)
  console.log(`\nPerf gate: ${WEB}/perf.html (library ${process.env.ASSET_STUDIO_HOME}). Ctrl+C to stop.\n`)
} else {
  console.error('The server or Vite did not start (is something else on port 5173 or 5371?)')
  stop()
}
