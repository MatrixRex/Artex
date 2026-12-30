// Stops a running Artex before pnpm dev:desktop: the app window (installed or run from this repo) and the server on
// port 5360, so the dev server can take that port. Refuses while jobs are running, unless --force.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const port = Number(process.env.ASSET_STUDIO_PORT) || 5360
const force = process.argv.includes('--force')
// this checkout's own Electron, quoted for PowerShell
const electron = fileURLToPath(new URL('../node_modules', import.meta.url)).replaceAll("'", "''")

const health = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) })
  .then((r) => (r.ok ? r.json() : null), () => null)
if (health?.app === 'asset-studio' && health.idle === false && !force) {
  console.error(`Artex is running jobs: wait for them, or run pnpm dev:desktop -- --force (jobs stop)`)
  process.exit(1)
}

// Artex.exe (installed), any Electron started from this repo (the shortcut's, or a dev window left over from an earlier
// run), and whatever listens on the port (or on Vite's 5173 from an earlier dev run). Other Electron apps are left alone.
const ps = `
$ids = @()
Get-CimInstance Win32_Process | Where-Object {
  ($_.Name -eq 'Artex.exe') -or
  ($_.Name -eq 'electron.exe' -and "$($_.ExecutablePath)".StartsWith('${electron}', 'OrdinalIgnoreCase'))
} | ForEach-Object { $ids += $_.ProcessId }
Get-NetTCPConnection -LocalPort ${port},5173 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $ids += $_.OwningProcess }
$ids | Sort-Object -Unique | ForEach-Object { try { Stop-Process -Id $_ -Force -ErrorAction Stop; "stopped $_" } catch {} }`
const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim()
console.log(out ? `Closed the running Artex (${out.split('\n').length} processes)` : 'No Artex running')
