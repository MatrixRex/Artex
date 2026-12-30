/** Artex desktop shell. Runs the studio server as a child process (Electron's own Node, so no separate runtime is
 *  shipped) and shows it in a native window. Native dialogs, single instance, .artex files and updates live here. */
const { app, BrowserWindow, dialog, ipcMain, shell, Menu } = require('electron')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setupUpdates } = require('./updates.cjs')

const HOME = path.resolve(process.env.ASSET_STUDIO_HOME || path.join(os.homedir(), 'AssetStudio'))
const PORT = Number(process.env.ASSET_STUDIO_PORT) || 5360
const URL_ = `http://127.0.0.1:${PORT}/`
// Packaged: the server and interface sit in resources/artex-app (see scripts/package.mjs); from the repo: apps/server/dist.
const SERVER = app.isPackaged
  ? path.join(process.resourcesPath, 'artex-app', 'apps', 'server', 'dist', 'server.mjs')
  : path.resolve(__dirname, '..', 'server', 'dist', 'server.mjs')
const ICON = path.join(__dirname, 'icon.ico')
// pnpm dev:desktop: the window shows Vite's dev server (hot reload) and the server runs from source (tsx watch).
const DEV = process.argv.includes('--dev')
const DEV_URL = 'http://localhost:5173/' // Vite's own address (it may listen on IPv6 only)
if (DEV) app.setPath('userData', path.join(app.getPath('appData'), 'artex-dev')) // its own instance lock beside the installed app
// Windows names a notification's sender by the app's AppUserModelID (else it says "Electron"). The installer's shortcuts
// carry electron-builder's appId; run from the repo there is no such shortcut, so the ID is registered for this user.
const APP_ID = 'studio.artex.desktop'
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID)
  const key = `HKCU\\Software\\Classes\\AppUserModelId\\${APP_ID}`
  const png = path.join(__dirname, 'build', 'icon.png')
  for (const [name, value] of [['DisplayName', 'Artex'], ...(fs.existsSync(png) ? [['IconUri', png]] : [])])
    spawn('reg', ['add', key, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => {})
}

let child = null
let win = null
let quitting = false

async function health() {
  try {
    const r = await fetch(`${URL_}api/health`, { signal: AbortSignal.timeout(1500) })
    return r.ok ? await r.json() : null
  } catch {
    return null
  }
}

/** A .artex file (or project.artex) the app was started with. */
const fileArg = (argv) => argv.slice(1).find((a) => /\.artex$/i.test(a) && fs.existsSync(a)) ?? ''

/** Open a project in the running studio. The window URL to show it in, or '' when a window already has it. */
async function openRequested(file) {
  if (!file) return URL_
  try {
    const r = await fetch(`${URL_}api/projects/open-path`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio': '1' },
      body: JSON.stringify({ path: file, show: true }),
    })
    const data = await r.json()
    if (!r.ok || !data.id) return URL_
    return data.shown ? '' : `${URL_}#p=${encodeURIComponent(data.id)}`
  } catch {
    return URL_
  }
}

let restarting = false
function startServer() {
  // What the server says before it can open its own log (a missing module, say) ends up in the same file.
  fs.mkdirSync(HOME, { recursive: true })
  const err = fs.openSync(path.join(HOME, 'server.log'), 'a')
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER, '--app', '--child', '--port', String(PORT)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'ignore', err],
    windowsHide: true,
  })
  fs.closeSync(err)
  child.on('exit', (code) => {
    child = null
    if (restarting) {
      restarting = false
      return startServer()
    }
    // The server ends itself once the window is gone and nothing is running; then so does the app.
    if (!quitting && code) dialog.showErrorBox('Artex', `The Artex server stopped (code ${code}). See ${path.join(HOME, 'server.log')}.`)
    quit()
  })
}

/** A new server build (pnpm build on a machine running from the repo): restart the server once no jobs are running;
 *  the window reconnects by itself. */
function watchServerBuild() {
  let waiting = false
  fs.watchFile(SERVER, { interval: 2000 }, (cur, prev) => {
    if (cur.mtimeMs !== prev.mtimeMs) waiting = true
  })
  setInterval(async () => {
    if (!waiting || restarting || !child) return
    const h = await health()
    if (h && h.idle === false) return
    waiting = false
    restarting = true
    child.kill()
  }, 3000).unref()
}

async function serverReady() {
  for (let i = 0; i < 120; i++) {
    if ((await health())?.app === 'asset-studio') return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

function quit() {
  quitting = true
  app.quit()
}

/** Where the window was last time (the page reports it to the server, which keeps window.json). */
function savedBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(path.join(HOME, 'window.json'), 'utf8'))
    return [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w >= 400 && b.h >= 300 ? b : null
  } catch {
    return null
  }
}

function openWindow(url) {
  const b = savedBounds()
  win = new BrowserWindow({
    ...(b ? { x: b.x, y: b.y, width: b.w, height: b.h } : { width: 1600, height: 1000 }),
    minWidth: 800, minHeight: 500, backgroundColor: '#17171a', title: 'Artex', icon: ICON, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  })
  if (!b || b.max) win.maximize()
  win.once('ready-to-show', () => win.show())
  const u = new URL(url)
  u.searchParams.set('window', 'app')
  win.loadURL(u.toString())
  // Links to other sites open in the browser; the app itself stays in this window.
  win.webContents.setWindowOpenHandler(({ url: to }) => {
    if (/^https?:/i.test(to) && new URL(to).origin !== new URL(URL_).origin) shell.openExternal(to)
    return { action: 'deny' }
  })
  win.webContents.on('before-input-event', (e, i) => {
    const inspect = i.key.toLowerCase() === 'i' && ((i.control && i.shift) || (i.meta && i.alt))
    if (i.type === 'keyDown' && (i.key === 'F12' || inspect)) win.webContents.toggleDevTools()
  })
  // Native right-click menu for editable fields and text selections, including spellcheck suggestions.
  win.webContents.on('context-menu', (_e, params) => {
    const template = buildContextMenu(win.webContents, params)
    if (template.length) Menu.buildFromTemplate(template).popup({ window: win })
  })
  win.on('closed', () => (win = null))
}

/** Build a native context menu template for spellcheck suggestions, editable fields, and text selections. */
function buildContextMenu(webContents, params) {
  const template = []
  if (params.misspelledWord) {
    if (params.dictionarySuggestions.length) {
      for (const suggestion of params.dictionarySuggestions) {
        template.push({
          label: suggestion,
          click: () => webContents.replaceMisspelling(suggestion),
        })
      }
    } else {
      template.push({ label: 'No spelling suggestions', enabled: false })
    }
    template.push(
      { type: 'separator' },
      {
        label: 'Add to dictionary',
        click: () => webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      },
    )
  }
  if (params.isEditable) {
    if (template.length) template.push({ type: 'separator' })
    const f = params.editFlags
    template.push(
      { role: 'undo', enabled: f.canUndo },
      { role: 'redo', enabled: f.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: f.canCut },
      { role: 'copy', enabled: f.canCopy },
      { role: 'paste', enabled: f.canPaste },
      { role: 'delete', enabled: f.canDelete },
      { type: 'separator' },
      { role: 'selectAll', enabled: f.canSelectAll },
    )
  } else if (params.selectionText?.trim()) {
    template.push({ role: 'copy', enabled: params.editFlags.canCopy })
  }
  return template
}

/** The web app's file and folder dialogs: native, in front of the window, with real paths. */
ipcMain.handle('dialog', async (e, r) => {
  const parent = BrowserWindow.fromWebContents(e.sender) ?? undefined
  // "Artex project (*.artex)|*.artex|All files (*.*)|*.*" -> Electron's filters.
  const parts = String(r.filter ?? '').split('|')
  const filters = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const ext = parts[i + 1].split(';').map((s) => s.trim().replace(/^\*\./, '')).filter(Boolean)
    filters.push({ name: parts[i], extensions: ext.length ? ext : ['*'] })
  }
  if (r.kind === 'save') {
    const out = await dialog.showSaveDialog(parent, {
      title: r.title, defaultPath: path.join(r.initial || app.getPath('documents'), r.name || ''), ...(filters.length ? { filters } : {}),
    })
    return out.canceled ? null : out.filePath
  }
  const out = await dialog.showOpenDialog(parent, {
    title: r.title, defaultPath: r.initial || undefined, ...(filters.length ? { filters } : {}),
    properties: r.kind === 'folder' ? ['openDirectory', 'createDirectory'] : ['openFile'],
  })
  return out.canceled ? null : out.filePaths[0]
})

/** A notification was clicked: the window comes to the front. */
ipcMain.handle('focus', (e) => {
  const w = BrowserWindow.fromWebContents(e.sender)
  if (!w) return
  if (w.isMinimized()) w.restore()
  w.show()
  w.focus()
})

/** Export to folder: a picture into a folder the user picked (a file of the same name is replaced). */
ipcMain.handle('writeFile', async (_e, dir, name, data) => {
  if (typeof dir !== 'string' || typeof name !== 'string' || name !== path.basename(name) || !(await fs.promises.stat(dir)).isDirectory()) throw new Error('Not a file in a folder')
  await fs.promises.writeFile(path.join(dir, name), Buffer.from(data))
})

const lock = app.requestSingleInstanceLock()
if (!lock) {
  app.quit()
} else {
  /** A .artex file opened while the app runs: show it, in the window if there is one. */
  async function showRequested(file) {
    const at = await openRequested(file)
    if (!win) return at && openWindow(at)
    if (win.isMinimized()) win.restore()
    win.focus()
    if (at && at !== URL_) win.loadURL(at)
  }
  app.on('second-instance', (_e, argv) => showRequested(fileArg(argv)))
  // macOS hands files over as an event, not in argv; one that comes before the window is up is kept for start-up.
  let startFile = ''
  let started = false
  app.on('open-file', (e, file) => {
    e.preventDefault()
    if (started) showRequested(file)
    else startFile = file
  })
  // Clicking the Dock icon with no window open (the server still finishing its jobs) brings one back.
  app.on('activate', () => started && !win && openWindow(URL_))
  // The server's own exit is the way out; closing the window alone leaves running jobs to finish.
  app.on('window-all-closed', () => child || quit())
  app.on('before-quit', () => {
    quitting = true
    child?.kill()
  })

  app.whenReady().then(async () => {
    // No menu bar on Windows. macOS always shows one, and its Edit menu is what makes copy, paste and undo work in text
    // fields (and Cmd+Q, Cmd+W, Cmd+M the window ones).
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null)
    if (DEV) return startDev()
    // A newer required version is installed before anything starts.
    if (!(await setupUpdates({ health, quit, getWindow: () => win, HOME }))) return
    if ((await health())?.app !== 'asset-studio') {
      startServer()
      if (!app.isPackaged) watchServerBuild()
      if (!(await serverReady())) {
        dialog.showErrorBox('Artex', `The Artex server did not start. See ${path.join(HOME, 'server.log')}.`)
        return quit()
      }
    }
    openWindow((await openRequested(startFile || fileArg(process.argv))) || URL_)
    started = true
  })
}

/** Dev: wait for Vite, open the window on it, and restart the shell itself when main/preload change. */
async function startDev() {
  for (let i = 0; i < 240; i++) {
    if (await fetch(DEV_URL, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false)) break
    await new Promise((r) => setTimeout(r, 500))
  }
  openWindow(DEV_URL)
  let timer
  fs.watch(__dirname, (_e, f) => {
    if (!/\.cjs$/.test(f ?? '')) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      app.relaunch()
      app.exit(0)
    }, 300)
  })
}
