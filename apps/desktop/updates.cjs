/** Updates. The installed app checks a feed (a folder of files served over http or from a share: latest.yml, the
 *  installer, and min-version.json). A new version downloads in the background and installs when the app is next
 *  quit; the user is asked to restart once no jobs are running. min-version.json ({"min": "1.4.0"}) makes a release
 *  required: older versions install it before anything else starts. Not used when running from the repo.
 *
 *  macOS: electron-updater (Squirrel.Mac) only takes an update signed with the same Apple Developer ID, which Artex
 *  does not have. So the Mac app reads latest-mac.yml itself, downloads the .zip, checks its sha512 and signature and,
 *  on restart, a detached script swaps the new Artex.app in for the old one and opens it. Files the app downloads
 *  itself get no quarantine flag, so Gatekeeper does not ask again. When the app cannot replace itself (run from a
 *  translocated copy, a folder it cannot write, or macOS refused the move: App Management) it falls back to the .dmg:
 *  downloaded to Downloads and opened for the user to drag into Applications. User steps: docs/install-mac.md. */
const { app, BrowserWindow, dialog, shell } = require('electron')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { once } = require('node:events')
const run = promisify(execFile)

const newer = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

/** The feed address electron-builder wrote next to the app. */
function feedUrl() {
  try {
    const yml = fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8')
    return yml.match(/^url:\s*(.+)$/m)?.[1].trim().replace(/^['"]|['"]$/g, '').replace(/\/?$/, '/') ?? ''
  } catch {
    return ''
  }
}

async function minVersion(url) {
  try {
    const r = await fetch(`${url}min-version.json`, { signal: AbortSignal.timeout(4000), cache: 'no-store' })
    return r.ok ? String((await r.json()).min ?? '') : ''
  } catch {
    return ''
  }
}

/** Shows progress while an update downloads. */
function progressWindow(title = 'Updating Artex') {
  const w = new BrowserWindow({ width: 420, height: 150, frame: false, resizable: false, backgroundColor: '#17171a', alwaysOnTop: true,
    webPreferences: { sandbox: true } })
  const page = (t) => `data:text/html;charset=utf-8,${encodeURIComponent(
    `<body style="margin:0;font:15px system-ui,Segoe UI,sans-serif;color:#e8e8ea;background:#17171a;display:grid;place-items:center;height:100vh"><div style="text-align:center"><div style="font-size:18px;margin-bottom:8px">${title}</div><div>${t}</div></div>`)}`
  w.loadURL(page('Checking…'))
  let last = ''
  const set = (t) => t !== last && w.loadURL(page((last = t)))
  return { set, close: () => w.destroy() }
}

/** The newest version in the Mac feed: { version, zip, dmg } (each { url, sha512 }, either may be missing) or null. */
async function latestMac(url) {
  try {
    const r = await fetch(`${url}latest-mac.yml`, { signal: AbortSignal.timeout(8000), cache: 'no-store' })
    return r.ok ? parseMacFeed(await r.text(), url) : null
  } catch {
    return null
  }
}

/** latest-mac.yml: `version:`, then `files:` entries of `- url:` with `sha512:` (and size) under each. */
function parseMacFeed(yml, base) {
  const unq = (s) => s.trim().replace(/^['"]|['"]$/g, '')
  const version = yml.match(/^version:\s*(.+)$/m)?.[1]
  const files = []
  for (const line of yml.split(/\r?\n/)) {
    const u = line.match(/^\s*-\s*url:\s*(.+)$/)
    if (u) files.push({ url: new URL(unq(u[1]), base).toString() })
    const s = line.match(/^\s+sha512:\s*(.+)$/)
    if (s && files.length && !files.at(-1).sha512) files.at(-1).sha512 = unq(s[1])
  }
  const zip = files.find((f) => /\.zip$/i.test(f.url))
  const dmg = files.find((f) => /\.dmg$/i.test(f.url))
  return version && (zip || dmg) ? { version: unq(version), zip, dmg } : null
}

/** Download to a file (a .part file until it is complete, checked against sha512 when given); the file's path. */
async function download(from, file, onPercent, sha512) {
  const r = await fetch(from)
  if (!r.ok || !r.body) throw new Error(`The download failed (${r.status})`)
  const total = Number(r.headers.get('content-length')) || 0
  const part = `${file}.part`
  const out = fs.createWriteStream(part)
  const hash = crypto.createHash('sha512')
  let got = 0
  try {
    for await (const chunk of r.body) {
      got += chunk.length
      hash.update(chunk)
      if (!out.write(chunk)) await once(out, 'drain')
      if (total) onPercent(Math.floor((got / total) * 100))
    }
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())))
    if (sha512 && hash.digest('base64') !== sha512) throw new Error('The download is damaged (its checksum does not match).')
  } catch (e) {
    out.destroy()
    fs.rmSync(part, { force: true })
    throw e
  }
  fs.renameSync(part, file)
  return file
}

/** Runs a download with a progress window, offering Retry; its result, or null when the user gave up. */
async function withProgress(title, what, job) {
  for (;;) {
    const ui = progressWindow(title)
    try {
      const v = await job((t) => ui.set(t))
      ui.close()
      return v
    } catch (e) {
      ui.close()
      console.error('update:', e?.message ?? e)
      const a = dialog.showMessageBoxSync({ type: 'error', title: 'Artex', buttons: ['Retry', 'Cancel'], defaultId: 0, cancelId: 1,
        message: `${what} failed.`, detail: String(e?.message ?? e) })
      if (a === 1) return null
    }
  }
}

/** The .dmg into ~/Downloads (kept if already there); its path, or null when the user gave up. */
function downloadDmg(info) {
  const file = path.join(app.getPath('downloads') || path.join(os.homedir(), 'Downloads'), decodeURIComponent(path.basename(new URL(info.dmg.url).pathname)))
  if (fs.existsSync(file)) return file
  return withProgress(`Downloading Artex ${info.version}`, `The download of Artex ${info.version}`, (set) => download(info.dmg.url, file, (p) => set(`${p}%`), info.dmg.sha512))
}

const INSTALL = 'Drag Artex into Applications and replace the old one, then open it again.'

/** The running Artex.app, or '' when the app cannot replace itself there (translocated, or a folder it cannot write). */
function selfBundle() {
  const bundle = path.resolve(app.getPath('exe'), '../../..')
  if (!bundle.endsWith('.app') || bundle.includes('/AppTranslocation/')) return ''
  try {
    fs.accessSync(bundle, fs.constants.W_OK)
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK)
    return bundle
  } catch {
    return ''
  }
}

const STAGE = path.join(os.tmpdir(), 'artex-update')
/** What the swap script reports when it could not move the new app in (read at the next start). */
const resultFile = () => path.join(app.getPath('userData'), 'update-failed.json')

/** Download the .zip, check it, unpack it and check the new app's signature; the new Artex.app's path. */
async function prepareSelfUpdate(info, set) {
  fs.rmSync(STAGE, { recursive: true, force: true })
  fs.mkdirSync(STAGE, { recursive: true })
  const zip = await download(info.zip.url, path.join(STAGE, 'update.zip'), (p) => set(`${p}%`), info.zip.sha512)
  set('Checking…')
  const out = path.join(STAGE, 'app')
  await run('ditto', ['-x', '-k', zip, out])
  fs.rmSync(zip, { force: true })
  const name = fs.readdirSync(out).find((n) => n.endsWith('.app'))
  if (!name) throw new Error('The update has no app in it.')
  const next = path.join(out, name)
  await run('xattr', ['-dr', 'com.apple.quarantine', next]).catch(() => {})
  await run('codesign', ['--verify', '--deep', '--strict', next]).catch((e) => {
    throw new Error(`The update's signature does not check out: ${String(e?.stderr || e?.message || e).trim()}`)
  })
  return next
}

/** Starts the script that waits for this app to exit, moves the new app into its place and (with reopen) opens it.
 *  On a failed move it puts the old app back and writes resultFile(). */
function startSwap(next, bundle, version, reopen) {
  const script = `
pid="$1"; old="$2"; new="$3"; result="$4"; version="$5"; reopen="$6"; stage="$7"
i=0; while kill -0 "$pid" 2>/dev/null && [ $i -lt 240 ]; do sleep 0.5; i=$((i+1)); done
bak="$old.old-$$"
if mv "$old" "$bak"; then
  if mv "$new" "$old"; then rm -rf "$bak"; rm -f "$result"; rm -rf "$stage"
  else echo "move in failed" >&2; mv "$bak" "$old"; printf '{"version":"%s"}' "$version" > "$result"; fi
else echo "move aside failed" >&2; printf '{"version":"%s"}' "$version" > "$result"; fi
[ "$reopen" = 1 ] && open "$old"
exit 0`
  const log = fs.openSync(path.join(app.getPath('userData'), 'update.log'), 'w')
  spawn('/bin/sh', ['-c', script, 'artex-update', String(process.pid), bundle, next, resultFile(), version, reopen ? '1' : '0', STAGE],
    { detached: true, stdio: ['ignore', log, log] }).unref()
}

/** After a swap that macOS refused: say what to allow, or offer the .dmg. */
async function reportFailedSwap(url) {
  let failed
  try {
    failed = JSON.parse(fs.readFileSync(resultFile(), 'utf8'))
  } catch {
    return
  }
  fs.rmSync(resultFile(), { force: true })
  if (!newer(failed.version, app.getVersion())) return
  const a = dialog.showMessageBoxSync({ type: 'warning', title: 'Artex', buttons: ['Download the .dmg', 'Later'], defaultId: 0, cancelId: 1,
    message: `Artex could not update itself to ${failed.version}.`,
    detail: 'macOS did not let it replace itself. Allow Artex under System Settings > Privacy & Security > App Management and it updates next time, or download the .dmg and drag Artex into Applications.' })
  const info = a === 0 && (await latestMac(url))
  const file = info?.dmg && (await downloadDmg(info))
  if (file) await shell.openPath(file)
}

/** Mac: required versions before start-up, then a popup for each newer version. */
async function setupMacUpdates({ url, health, quit, getWindow, dry }) {
  const min = await minVersion(url)
  const latest = await latestMac(url)
  const bundle = selfBundle()
  if (dry) console.log(`update dry run: feed ${url}, running ${app.getVersion()}, required ${min || 'none'}, available ${latest?.version ?? 'none'}, replaces itself: ${bundle || 'no (uses the .dmg)'}`)
  if (dry) return true
  await reportFailedSwap(url)

  /** Download and check the update to replace this app with: the new app's path, '' when the user gave up, or null
   *  when it cannot replace itself (then the .dmg is used). */
  const prepare = async (info) => {
    if (!bundle || !info.zip) return null
    return (await withProgress(`Updating to Artex ${info.version}`, `The update to Artex ${info.version}`, (set) => prepareSelfUpdate(info, set))) ?? ''
  }
  /** The .dmg way; with `now`, open it straight away, otherwise once nothing runs and the user agrees. True when opened. */
  const viaDmg = async (info, now) => {
    const file = info.dmg && (await downloadDmg(info))
    if (!file) return false
    if (!now) {
      while ((await health())?.idle === false) await new Promise((r) => setTimeout(r, 5000))
      const go = await dialog.showMessageBox(getWindow() ?? undefined, { type: 'info', title: 'Artex', buttons: ['Quit and install', 'Later'], defaultId: 0, cancelId: 1,
        message: `Artex ${info.version} is downloaded.`, detail: `Artex quits and opens the download. ${INSTALL}` })
      if (go.response !== 0) {
        shell.showItemInFolder(file)
        return false
      }
    }
    await shell.openPath(file)
    return true
  }

  if (min && newer(min, app.getVersion())) {
    const a = dialog.showMessageBoxSync({ type: 'info', title: 'Artex', buttons: ['Update', 'Quit'], defaultId: 0, cancelId: 1,
      message: `Artex needs to update to ${latest?.version ?? min} before it can start.`,
      detail: latest ? `You have ${app.getVersion()}.${bundle ? ' Artex reopens when it is done.' : ` ${INSTALL}`}` : 'The update feed has no newer version yet. Try again later.' })
    if (a === 0 && latest) {
      const next = await prepare(latest)
      if (next) startSwap(next, bundle, latest.version, true)
      else if (next === null) await viaDmg(latest, true)
    }
    quit()
    return false
  }

  // An optional update: ask once per version; once it is ready and nothing is running, ask for a restart. Later
  // installs it when Artex next quits.
  const offered = new Set()
  let ready = null
  app.on('will-quit', () => {
    if (ready) startSwap(ready.next, bundle, ready.version, false)
    ready = null
  })
  const check = async () => {
    const info = await latestMac(url)
    if (!info || !newer(info.version, app.getVersion()) || offered.has(info.version)) return
    offered.add(info.version)
    const ask = await dialog.showMessageBox(getWindow() ?? undefined, { type: 'info', title: 'Artex', buttons: ['Update', 'Later'], defaultId: 0, cancelId: 1,
      message: `Artex ${info.version} is available.`, detail: `You have ${app.getVersion()}.` })
    if (ask.response !== 0) return
    const next = await prepare(info)
    if (next === '') return
    if (next === null) {
      if (await viaDmg(info, false)) quit()
      return
    }
    ready = { next, version: info.version }
    while ((await health())?.idle === false) await new Promise((r) => setTimeout(r, 5000))
    const go = await dialog.showMessageBox(getWindow() ?? undefined, { type: 'info', title: 'Artex', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
      message: `Artex ${info.version} is ready.`, detail: 'Restart to update. It also installs when you next quit Artex.' })
    if (go.response !== 0) return
    startSwap(next, bundle, info.version, true)
    ready = null
    quit()
  }
  setTimeout(check, 5000)
  setInterval(check, 4 * 60 * 60 * 1000).unref()
  return true
}

/** Resolves true when the app should go on starting, false when it is being replaced or has quit. */
async function setupUpdates({ health, quit, getWindow }) {
  if (!app.isPackaged) return true
  const url = feedUrl()
  if (!url) return true
  // ARTEX_UPDATE_DRY_RUN=1 only checks and logs: nothing is downloaded or installed (for trying a build safely).
  const dry = process.env.ARTEX_UPDATE_DRY_RUN === '1'
  if (process.platform === 'darwin') return setupMacUpdates({ url, health, quit, getWindow, dry })
  const { autoUpdater } = require('electron-updater')
  autoUpdater.autoDownload = !dry
  autoUpdater.autoInstallOnAppQuit = !dry
  autoUpdater.on('error', (e) => console.error('update:', e?.message ?? e))

  const min = await minVersion(url)
  if (dry) console.log(`update dry run: feed ${url}, running ${app.getVersion()}, required ${min || 'none'}`)
  if (min && newer(min, app.getVersion()) && !dry) {
    const ui = progressWindow()
    for (;;) {
      try {
        autoUpdater.on('download-progress', (p) => ui.set(`${Math.round(p.percent)}%`))
        const r = await autoUpdater.checkForUpdates()
        if (!r?.isUpdateAvailable) throw new Error(`Version ${min} or newer is required, but the update feed has no newer version.`)
        await autoUpdater.downloadUpdate()
        ui.set('Restarting…')
        autoUpdater.quitAndInstall(true, true)
        return false
      } catch (e) {
        const a = dialog.showMessageBoxSync({ type: 'error', title: 'Artex', buttons: ['Retry', 'Quit'], defaultId: 0, cancelId: 1,
          message: 'Artex needs to update before it can start.', detail: String(e?.message ?? e) })
        if (a === 1) { ui.close(); quit(); return false }
      }
    }
  }

  // An optional update: download quietly; once nothing is running, ask for a restart (or it installs on quit).
  let asked = false
  autoUpdater.on('update-downloaded', async (info) => {
    if (asked) return
    asked = true
    while ((await health())?.idle === false) await new Promise((r) => setTimeout(r, 5000))
    const win = getWindow()
    const a = await dialog.showMessageBox(win ?? undefined, { type: 'info', title: 'Artex', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
      message: `Artex ${info.version} is ready.`, detail: 'Restart to update. It also installs when you next quit Artex.' })
    if (a.response === 0) autoUpdater.quitAndInstall()
  })
  const check = () => autoUpdater.checkForUpdates().then((r) => dry && console.log(`update dry run: available ${r?.updateInfo?.version}`)).catch(() => {})
  setTimeout(check, 5000)
  setInterval(check, 4 * 60 * 60 * 1000).unref()
  return true
}

module.exports = { setupUpdates }
