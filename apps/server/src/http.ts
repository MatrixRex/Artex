/** HTTP API + WebSocket + the built web app.
 *
 * Localhost only. The Host check stops DNS rebinding; every write needs the X-Studio header, which a
 * cross-site form or simple request cannot send, so other web pages cannot drive the studio.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { Hono, type Context } from 'hono'
import { createNodeWebSocket } from '@hono/node-ws'
import type { WSContext } from 'hono/ws'
import type { BoardPatch, Box, GenerateRequest, Preset, Role, VariationRequest } from '@studio/core'
import { applyBoardPatch, history, importImages, setActive, toBoard } from './board.ts'
import { events } from './events.ts'
import { decodeDataUrl } from './imaging.ts'
import { clearCover, coverFile, projectPreview, setCover } from './preview.ts'
import { saveBounds } from './window.ts'
import { saveVector, type SaveVector } from './vector.ts'
import { newEmpty, paintBlank, type NewEmpty } from './emptyCard.ts'
import { branchChat, newChat, replyInChat, restoreRef, retryAnswer, settleProposal } from './chat.ts'
import { alignAnimation, animationEdit, exportAnimation, makeAnimation, redetectGrid, setGrid, useAsSheet } from './animation.ts'
import { extractVideoFrame, extractVideoFrames, importVideo, setVideoPoster, setVideoRange, videoExt, videoFiles } from './video.ts'
import { importModel, modelExt, modelFiles, renderModelCards, setModelPoster } from './model.ts'
import type { AnimGrid, ModelCamera, ModelMeta } from '@studio/core'
import { fontFile } from './fonts.ts'
import { cropVersion } from './versionCrop.ts'
import { runVectorize, type VectorizeRequest } from './vectorAI.ts'
import { applyPaint, paintReady, savePaint, type SavePaint } from './paint.ts'
import { deleteProject } from './remove.ts'
import { reveal, showDialog, type DialogRequest } from './dialog.ts'
import { exportProject, exportToTemp, fileNameOf, openPath, openUpload } from './artexfile.ts'
import { enableHistory, gitStatus, openVersionCopy, restoreVersion, saveVersion, thumbFile, versions as gitVersions } from './git.ts'
import { splitCharacter } from './character.ts'
import { extractTexture } from './texture.ts'
import { runConvert, runDescribe, runDetect, runExtract } from './jobs.ts'
import { changeGlobalSettings, changeSettings, settingsOf } from './settings.ts'
import { createImported, importGuide, importImage } from './contextImport.ts'
import { addFolder, addRefs, copyContext, deleteModule, draftContext, getContext, locateFolder, refFile, refreshContext, removeFolder, removeRef, saveModule, setContext, type ModuleInput } from './context.ts'
import { getMemory, setMemory } from './memory.ts'
import { NotFound, Project } from './project.ts'
import { PROJECTS_DIR, WEB_DIST } from './paths.ts'
import { queue } from './queue.ts'
import { aiState, ProviderError, testEntry } from './ai/index.ts'
import { deleteEntry, getEntry, pasteMcp, saveEntry, setEntryKey, setPermission, setRole } from './ai/registry.ts'
import { cancelLink, currentLink, nextLink, runStep, startLink } from './ai/link.ts'
import { errorHelp, runHelp } from './ai/help.ts'
import { cancelFlow, connectKey, currentFlow, sendCode, signOut, startFlow } from './ai/signin.ts'
import { redact } from './ai/secrets.ts'
import { finishSignIn, listTools, signIn, suggest } from './ai/drivers/mcp.ts'
import { decideToolCall } from './tools.ts'
import { enhancePrompt, runGenerate, runVariations } from './gen.ts'
import { branch, crop, rerun, runEdit, runReprompt, upscale, type EditRequest, type RepromptRequest } from './edit.ts'
import { run3dImage, run3dText } from './model3d.ts'
import { clearViews, makeViews, type Side } from './views.ts'
import { runCardSheet, type SheetRequest } from './sheet.ts'
import { runComposite, type CompositeRequest } from './composite.ts'
import { runMakeSlides, slidesFiles, slidesOp, type MakeSlides, type SlidesOp } from './slides.ts'

/** What a slide page may do: run its own inline script and show its embedded pictures, nothing else. */
const SLIDES_CSP = "sandbox allow-scripts; default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
import { archive, reinsert } from './archive.ts'
import { contactSheet, exportData, exportPlan, exportZip, purge, purgeCandidates, zip } from './export.ts'
import { cancelRun, deleteRecipe, listRecipes, listRuns, planFromGoal, resetRecipe, resolveRun, saveRecipe, startRun, type StartRun } from './recipes.ts'
import { deletePreset, listPresets, resetPreset, savePreset, usageToday } from './library.ts'
import { landCapture, linkToUnity, nextForUnity, sendToUnity, unityFailed, unityStatus } from './unity.ts'
import { brushFile, deleteBrushes, listBrushes, saveBrushes, saveBrushFile } from './brushes.ts'

export const VERSION = '1.3.1'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
  '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
}

const clients = new Set<WSContext>()
let lastClient = Date.now()
export const windows = {
  count: () => clients.size,
  /** Time since the last window was open. */
  idleMs: () => (clients.size ? 0 : Date.now() - lastClient),
}
events.on((e) => {
  const msg = JSON.stringify(e)
  for (const ws of clients) ws.send(msg)
})

/** Which build of the interface is on disk (open windows reload when it changes). */
export function webBuild() {
  try {
    return String(fs.statSync(path.join(WEB_DIST, 'index.html')).mtimeMs)
  } catch {
    return ''
  }
}
let lastBuild = webBuild()
setInterval(() => {
  const b = webBuild()
  if (b && b !== lastBuild) {
    lastBuild = b
    events.emit({ type: 'build', id: b })
  }
}, 2000).unref()

export function createApp(port: number) {
  const app = new Hono()
  const ws = createNodeWebSocket({ app })
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])
  const origins = new Set([...hosts, 'localhost:5173', '127.0.0.1:5173'].map((h) => `http://${h}`))

  app.use('*', async (c, next) => {
    if (!hosts.has((c.req.header('host') ?? '').toLowerCase())) return c.text('bad host', 421)
    if (c.req.method !== 'GET' && c.req.path.startsWith('/api/') && c.req.header('x-studio') !== '1') return c.json({ error: 'forbidden' }, 403)
    await next()
  })

  app.onError((e, c) => {
    if (e instanceof NotFound) return c.json({ error: e.message }, 404)
    if (e instanceof ProviderError) return c.json({ error: e.message }, 502)
    // Plain Errors are expected ("Nothing to do"); keep stacks for real bugs (TypeError etc.).
    console.error(`[http] ${c.req.method} ${c.req.path}:`, redact(e.constructor === Error ? e.message : (e.stack ?? String(e))))
    return c.json({ error: redact((e as Error).message || String(e)) }, 400)
  })

  // -- app-wide -------------------------------------------------------------
  app.get('/api/health', (c) => c.json({ app: 'asset-studio', version: VERSION, pid: process.pid, idle: queue.idle(), build: webBuild() }))

  app.get(
    '/api/ws',
    ws.upgradeWebSocket((c) => {
      const origin = c.req.header('origin')
      return {
        onOpen(_e, socket) {
          if (origin && !origins.has(origin)) return socket.close(1008, 'origin')
          clients.add(socket)
          socket.send(JSON.stringify({ type: 'jobs', jobs: queue.payload() }))
          socket.send(JSON.stringify({ type: 'build', id: webBuild() }))
        },
        onClose(_e, socket) {
          clients.delete(socket)
          lastClient = Date.now()
        },
      }
    }),
  )

  app.post('/api/window', async (c) => {
    saveBounds(await c.req.json())
    return c.json({ ok: true })
  })
  // A system font file, for text to outlines in vector cards (fonts.ts).
  app.get('/api/font', (c) => {
    const f = fontFile(c.req.query('family') ?? '', c.req.query('bold') === '1', c.req.query('italic') === '1')
    if (!f) return c.json({ error: 'font not found' }, 404)
    return c.body(fs.readFileSync(f.file), 200, { 'content-type': 'font/ttf', 'cache-control': 'max-age=3600', 'x-font-italic': f.italic ? '1' : '0' })
  })
  app.get('/api/projects', (c) => c.json({ projects: Project.list() }))
  app.post('/api/projects', async (c) => {
    const { name, from, location } = await c.req.json<{ name?: string; from?: string; location?: string }>()
    if (!name?.trim()) throw new Error('Give the project a name')
    const p = Project.create(name, location?.trim() || undefined)
    // Start from another project's settings and context.
    if (from) {
      p.setSettings(Project.get(from).settings())
      copyContext(Project.get(from), p)
    }
    return c.json({ id: p.id })
  })
  // Projects anywhere: open a project folder, point a moved one at its new place, take one off the list.
  app.post('/api/projects/open', async (c) => {
    const { folder } = await c.req.json<{ folder?: string }>()
    if (!folder?.trim()) throw new Error('Choose a project folder')
    return c.json(Project.openFolder(folder))
  })
  app.post('/api/projects/locate', async (c) => {
    const { id, folder } = await c.req.json<{ id?: string; folder?: string }>()
    if (!id || !folder?.trim()) throw new Error('Choose the project folder')
    return c.json({ id: Project.locate(id, folder).id })
  })
  app.post('/api/projects/forget', async (c) => {
    Project.forget((await c.req.json<{ id: string }>()).id)
    return c.json({ ok: true })
  })
  // .artex files: open a picked or double-clicked path (folder, project.artex or packed file), or a dropped file.
  app.post('/api/projects/open-path', async (c) => {
    const { path: target, show } = await c.req.json<{ path?: string; show?: boolean }>()
    if (!target?.trim()) throw new Error('Choose a project')
    const r = openPath(target)
    // Double-clicked (the launcher asks to show it): an open app window switches to it.
    const shown = !!show && windows.count() > 0
    if (shown) events.emit({ type: 'open', project: r.id })
    return c.json({ ...r, shown })
  })
  app.post('/api/projects/open-upload', async (c) => c.json(openUpload(Buffer.from(await c.req.arrayBuffer()))))
  // A Windows file or folder dialog (the window can't show one with real paths).
  app.post('/api/dialog', async (c) => c.json({ path: await showDialog(await c.req.json<DialogRequest>()) }))

  // AI connections (ai/). Every route answers with the whole state; no secret is ever in it.
  // A body that does not parse is not echoed back or logged: it may hold a key.
  const body = <T>(c: Context) => c.req.json<T>().catch(() => Promise.reject(new Error('Bad request')))
  app.get('/api/ai', (c) => c.json(aiState()))
  app.post('/api/ai/entries', async (c) => {
    const { id } = saveEntry(await body(c))
    return c.json({ id, state: aiState() })
  })
  app.post('/api/ai/entries/delete', async (c) => {
    deleteEntry((await body<{ id: string }>(c)).id)
    return c.json(aiState())
  })
  // `value` '' removes the key.
  app.post('/api/ai/secrets', async (c) => {
    const b = await body<{ entry: string; value: string }>(c)
    setEntryKey(b.entry, String(b.value ?? '').trim())
    return c.json(aiState())
  })
  app.post('/api/ai/mcp/paste', async (c) => {
    const ids = pasteMcp(String((await body<{ json: string }>(c)).json ?? ''))
    // Also reached by `artex mcp add`: an open window shows it.
    events.emit({ type: 'ai' })
    return c.json({ ids, state: aiState() })
  })
  // Listing an MCP server's tools starts it: only on the user's click (a write, so no other website can ask).
  app.post('/api/ai/mcp/tools', async (c) => {
    const e = getEntry((await body<{ id: string }>(c)).id)
    if (e?.driver !== 'mcp') throw new Error('No such MCP connection')
    const tools = await listTools(e)
    return c.json({ tools, suggested: suggest(tools) })
  })
  app.post('/api/ai/mcp/signin', async (c) => c.json({ url: await signIn((await body<{ id: string }>(c)).id, port) }))
  // Where a sign-in server sends the browser back. A read any page can make, so only a state Artex made counts.
  app.get('/api/ai/oauth/callback', async (c) => {
    const say = (text: string, status: 200 | 400) =>
      c.html(`<!doctype html><meta charset="utf-8"><title>Artex</title><p>${text.replace(/[&<>]/g, (x) => `&#${x.charCodeAt(0)};`)}</p>`, status)
    try {
      const name = await finishSignIn(new URL(c.req.url).searchParams)
      return say(`Signed in to ${name}. Close this page and test the connection in Artex.`, 200)
    } catch (e) {
      return say(redact((e as Error).message), 400)
    }
  })
  app.post('/api/ai/tools', async (c) => {
    const b = await body<{ id: string; tool: string; permission: 'ask' | 'always' | 'never' }>(c)
    setPermission(b.id, String(b.tool ?? ''), b.permission)
    return c.json(aiState())
  })
  app.post('/api/ai/roles', async (c) => {
    const b = await body<{ role: Role; ref: string }>(c)
    setRole(b.role, String(b.ref ?? ''))
    return c.json(aiState())
  })
  // One-click set-up (ai/signin.ts). A request names a preset or a connection, never a command.
  app.post('/api/ai/help', async (c) => c.json({ help: await errorHelp(String((await body<{ error: string }>(c)).error ?? '')) }))
  app.post('/api/ai/help/run', async (c) => {
    const { id, action } = await body<{ id: string; action: number }>(c)
    return c.json({ help: await runHelp(String(id), Number(action)) })
  })
  app.get('/api/ai/signin', (c) => c.json({ flow: currentFlow() }))
  app.post('/api/ai/signin', async (c) => c.json({ flow: startFlow(await body(c)) }))
  app.post('/api/ai/signin/code', async (c) => {
    const b = await body<{ id: string; code: string }>(c)
    return c.json({ flow: sendCode(b.id, String(b.code ?? '')) })
  })
  app.post('/api/ai/signin/cancel', async (c) => c.json({ flow: cancelFlow((await body<{ id: string }>(c)).id) }))
  app.post('/api/ai/signin/key', async (c) => {
    const b = await body<{ preset: string; key: string }>(c)
    return c.json({ flow: connectKey(String(b.preset), String(b.key ?? '').trim()) })
  })
  // Adding an MCP server from a link (ai/link.ts). A request gives the link and says go on; what runs is the stored plan.
  app.get('/api/ai/link', (c) => c.json({ flow: currentLink() }))
  app.post('/api/ai/link', async (c) => c.json({ flow: startLink(String((await body<{ link: string }>(c)).link ?? '')) }))
  app.post('/api/ai/link/next', async (c) => c.json({ flow: nextLink(await body(c), port) }))
  app.post('/api/ai/link/run', async (c) => {
    const { id, step } = await body<{ id: string; step: number }>(c)
    return c.json({ flow: runStep(id, Number(step)) })
  })
  app.post('/api/ai/link/cancel', async (c) => c.json({ flow: cancelLink((await body<{ id: string }>(c)).id) }))
  app.post('/api/ai/signout', async (c) => {
    await signOut((await body<{ entry: string }>(c)).entry)
    return c.json(aiState())
  })
  app.post('/api/ai/test', async (c) => {
    const { id, spend } = await body<{ id: string; spend?: boolean }>(c)
    const result = await testEntry(id, spend === true)
    return c.json({ result, state: aiState() })
  })

  // The settings every project shares, for the Projects screen (no project is open there).
  app.get('/api/settings', (c) => c.json(changeGlobalSettings({})))
  app.post('/api/settings', async (c) => c.json(changeGlobalSettings(await c.req.json<Record<string, unknown>>())))
  app.get('/api/presets', (c) => c.json({ presets: listPresets() }))
  app.post('/api/presets', async (c) => c.json({ preset: savePreset(await c.req.json<Preset>()) }))
  app.post('/api/presets/delete', async (c) => {
    deletePreset((await c.req.json<{ id: string }>()).id)
    return c.json({ ok: true })
  })
  app.post('/api/presets/reset', async (c) => {
    resetPreset((await c.req.json<{ id: string }>()).id)
    return c.json({ ok: true })
  })
  app.post('/api/enhance', async (c) => {
    const b = await c.req.json<{ prompt: string; styles?: string[] }>()
    if (!b.prompt?.trim()) throw new Error('Nothing to enhance')
    return c.json({ prompt: await enhancePrompt(b.prompt, b.styles) })
  })
  app.get('/api/usage', (c) => c.json(usageToday()))
  app.get('/api/recipes', (c) => c.json({ recipes: listRecipes() }))
  app.post('/api/recipes', async (c) => c.json({ recipe: saveRecipe(await c.req.json()) }))
  app.post('/api/recipes/delete', async (c) => {
    deleteRecipe((await c.req.json<{ id: string }>()).id)
    return c.json({ ok: true })
  })
  app.post('/api/recipes/reset', async (c) => {
    resetRecipe((await c.req.json<{ id: string }>()).id)
    return c.json({ ok: true })
  })
  // Image edit's brush library (brushes.ts), for every project.
  app.get('/api/brushes', (c) => c.json({ brushes: listBrushes() }))
  app.post('/api/brushes', async (c) => c.json({ brushes: saveBrushes((await c.req.json<{ brushes: unknown }>()).brushes) }))
  app.post('/api/brushes/delete', async (c) => c.json({ brushes: deleteBrushes((await c.req.json<{ ids: unknown }>()).ids) }))
  app.post('/api/brushes/file', async (c) => c.json({ name: saveBrushFile(Buffer.from(await c.req.arrayBuffer())) }))
  app.get('/api/brushes/file/:name', (c) => {
    const full = brushFile(c.req.param('name'))
    return full ? c.body(fs.readFileSync(full), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable' }) : c.body(null, 404)
  })

  // -- per project ----------------------------------------------------------
  const P = (c: Context) => {
    const p = Project.get(c.req.param('pid')!)
    // Where the board is on screen, so new cards can go where the user is looking.
    const v = (c.req.header('x-view') ?? '').split(',').map(Number)
    if (v.length === 4 && v.every(Number.isFinite) && v[2]! > 0 && v[3]! > 0) p.view = { x: v[0]!, y: v[1]!, w: v[2]!, h: v[3]! }
    return p
  }

  app.get('/api/p/:pid/settings', (c) => c.json(settingsOf(P(c))))
  app.post('/api/p/:pid/settings', async (c) => c.json(changeSettings(P(c), await c.req.json<Record<string, unknown>>())))
  // The project context (context.ts): opening it fetches linked pages that are 10 minutes old; saving a module fetches
  // its new ones. Every change answers with the whole context.
  app.get('/api/p/:pid/context', async (c) => {
    await refreshContext(P(c))
    return c.json(await getContext(P(c)))
  })
  app.post('/api/p/:pid/context', async (c) => {
    setContext(P(c), await c.req.json())
    return c.json(await getContext(P(c)))
  })
  app.post('/api/p/:pid/context/module', async (c) => {
    const id = saveModule(P(c), await c.req.json<ModuleInput>())
    await refreshContext(P(c))
    return c.json({ id, context: await getContext(P(c)) })
  })
  app.post('/api/p/:pid/context/module/delete', async (c) => {
    const b = await c.req.json<{ folder?: string; id: string }>()
    deleteModule(P(c), b.folder ?? '', b.id)
    return c.json(await getContext(P(c)))
  })
  app.post('/api/p/:pid/context/folders', async (c) => {
    const b = await c.req.json<{ add?: string; remove?: string; locate?: string; path?: string }>()
    if (b.add) addFolder(P(c), b.add)
    if (b.remove) removeFolder(P(c), b.remove)
    if (b.locate && b.path) locateFolder(P(c), b.locate, b.path)
    await refreshContext(P(c))
    return c.json(await getContext(P(c)))
  })
  app.post('/api/p/:pid/context/refresh', async (c) => {
    await refreshContext(P(c), true)
    return c.json(await getContext(P(c)))
  })
  app.post('/api/p/:pid/context/refs', async (c) => {
    const b = await c.req.json<{ folder?: string; id: string; add?: string[]; remove?: string }>()
    if (b.add?.length) addRefs(P(c), b.folder ?? '', b.id, b.add)
    if (b.remove) removeRef(P(c), b.folder ?? '', b.id, b.remove)
    return c.json(await getContext(P(c)))
  })
  // Import guide (contextImport.ts): read and split a guide, show its pictures, then write the accepted modules.
  app.post('/api/p/:pid/context/import', async (c) => c.json(await importGuide(await c.req.json<{ file?: string; url?: string }>())))
  app.get('/api/p/:pid/context/import/:id/image/:n', async (c) => {
    const data = importImage(c.req.param('id'), Number(c.req.param('n')))
    if (!data) return c.body(null, 404)
    const png = await sharp(data).resize(256, 256, { fit: 'inside', withoutEnlargement: true }).png().toBuffer()
    return c.body(new Uint8Array(png), 200, { 'Content-Type': 'image/png' })
  })
  app.post('/api/p/:pid/context/import/:id/create', async (c) => {
    const r = createImported(P(c), c.req.param('id'), await c.req.json())
    return c.json({ ...r, context: await getContext(P(c)) })
  })
  // A module's reference picture, small (the dialog's thumbnails).
  app.get('/api/p/:pid/context/ref', async (c) => {
    const f = refFile(P(c), c.req.query('folder') ?? '', c.req.query('id') ?? '', c.req.query('ref') ?? '')
    if (!f) return c.body(null, 404)
    const png = await sharp(f).resize(256, 256, { fit: 'inside', withoutEnlargement: true }).png().toBuffer()
    return c.body(new Uint8Array(png), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' })
  })
  app.post('/api/p/:pid/context/draft', async (c) => c.json({ text: await draftContext(P(c), await c.req.json()) }))
  // The project memory (memory.ts): notes taken from finished chats.
  app.get('/api/p/:pid/memory', (c) => c.json(getMemory(P(c))))
  app.post('/api/p/:pid/memory', async (c) => c.json(setMemory(P(c), await c.req.json())))

  app.get('/api/p/:pid/file', async (c) => {
    const p = P(c)
    const rel = c.req.query('p') ?? ''
    const full = p.abs(rel)
    // Thumbnails of older images are made on first request.
    const thumb = rel.match(/^thumbs\/([\w-]+?)(?:\.c\d+)?\.webp$/)
    if (full && thumb && !fs.existsSync(full)) {
      const img = p.image(thumb[1])
      if (img) await p.ensureThumb(img)
    }
    // So are the 64 px minis the zoomed-out canvas draws.
    const mini = rel.match(/^minis\/([\w-]+?)(?:\.c\d+)?\.webp$/)
    if (full && mini && !fs.existsSync(full)) {
      const img = p.image(mini[1])
      if (img) await p.ensureMini(img)
    }
    if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) return c.body(null, 404)
    const type = MIME[path.extname(full).toLowerCase()] ?? 'application/octet-stream'
    // Files under images/ never change (every edit is a new file).
    const cache = 'public, max-age=31536000, immutable'
    // A page in a project (a slide card's) runs sandboxed: an opaque origin with no way to the API or the network.
    if (type.startsWith('text/html')) return c.body(fs.readFileSync(full), 200, { 'Content-Type': type, 'Cache-Control': cache, 'Content-Security-Policy': SLIDES_CSP })
    // A byte range (a <video> seeking in a video card's file).
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '')
    if (range) {
      const size = fs.statSync(full).size
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
      const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1
      if (!(start <= end && start < size)) return c.body(null, 416, { 'Content-Range': `bytes */${size}` })
      const buf = Buffer.alloc(end - start + 1)
      const fd = fs.openSync(full, 'r')
      try {
        fs.readSync(fd, buf, 0, buf.length, start)
      } finally {
        fs.closeSync(fd)
      }
      return c.body(new Uint8Array(buf), 206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': cache })
    }
    return c.body(fs.readFileSync(full), 200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': cache })
  })

  // The project as one .artex file: written where the save dialog said, or downloaded.
  app.post('/api/p/:pid/export', async (c) => {
    const b = await c.req.json<{ path?: string; current?: boolean }>()
    if (!b.path?.trim()) throw new Error('Choose where to save the file')
    return c.json(exportProject(P(c), b.path.trim(), { current: !!b.current }))
  })
  app.get('/api/p/:pid/export', (c) => {
    const p = P(c)
    const file = exportToTemp(p, { current: c.req.query('current') === '1' })
    const data = fs.readFileSync(file)
    fs.rmSync(file, { force: true })
    return c.body(data, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileNameOf(p))}`,
    })
  })
  // Suggested place: next to a project kept elsewhere, Documents for one in the library.
  app.get('/api/p/:pid/export-name', (c) => {
    const p = P(c)
    const parent = path.dirname(p.folder)
    const inLibrary = path.resolve(parent).toLowerCase() === path.resolve(PROJECTS_DIR).toLowerCase()
    return c.json({ name: fileNameOf(p), folder: inLibrary ? path.join(os.homedir(), 'Documents') : parent })
  })
  // Version history (git.ts).
  app.get('/api/p/:pid/git', async (c) => c.json(await gitStatus(P(c))))
  app.get('/api/p/:pid/git/log', async (c) => c.json({ versions: await gitVersions(P(c), { card: c.req.query('card') || undefined }) }))
  app.get('/api/p/:pid/git/thumb', (c) => {
    const file = thumbFile(P(c), c.req.query('sha') ?? '')
    if (!file || !fs.existsSync(file)) return c.body(null, 404)
    return c.body(fs.readFileSync(file), 200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' })
  })
  app.post('/api/p/:pid/git/enable', async (c) => c.json(await enableHistory(P(c))))
  app.post('/api/p/:pid/git/save', async (c) => c.json(await saveVersion(P(c), (await c.req.json<{ message?: string }>()).message ?? '')))
  app.post('/api/p/:pid/git/restore', async (c) => {
    const b = await c.req.json<{ sha: string; card?: string; changes?: 'save' | 'discard' }>()
    return c.json(await restoreVersion(P(c), b))
  })
  app.post('/api/p/:pid/git/copy', async (c) => c.json(await openVersionCopy(P(c), (await c.req.json<{ sha: string }>()).sha)))
  app.post('/api/p/:pid/reveal', (c) => {
    reveal(P(c).folder)
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/delete', (c) => {
    deleteProject(c.req.param('pid'))
    return c.json({ ok: true })
  })
  // The project image (?v=<when it was set>), and setting it from a card's image or an uploaded file.
  app.get('/api/p/:pid/cover', (c) => {
    const file = coverFile(P(c))
    if (!file) return c.body(null, 404)
    return c.body(fs.readFileSync(file), 200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' })
  })
  app.post('/api/p/:pid/cover', async (c) => {
    const b = await c.req.json<{ image?: string; data?: string; clear?: boolean }>()
    if (b.clear) clearCover(P(c))
    else await setCover(P(c), b)
    return c.json({ ok: true })
  })
  // The canvas picture on the home grid (?v=<rev> in the URL, so it can be cached for good).
  app.get('/api/p/:pid/preview', async (c) => {
    const file = await projectPreview(P(c))
    if (!file) return c.body(null, 204)
    return c.body(fs.readFileSync(file), 200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' })
  })
  app.get('/api/p/:pid/board', async (c) => {
    const p = P(c)
    await paintReady(p)
    return c.json(toBoard(p))
  })
  app.post('/api/p/:pid/board', async (c) => {
    applyBoardPatch(P(c), await c.req.json<BoardPatch>())
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/images', async (c) => {
    const b = await c.req.json<{ files: { data: string; name?: string }[]; x?: number; y?: number; into?: string }>()
    const at = typeof b.x === 'number' && typeof b.y === 'number' ? { x: b.x, y: b.y } : undefined
    return c.json({ ids: await importImages(P(c), (b.files ?? []).map((f) => ({ data: decodeDataUrl(f.data), name: f.name })), at, b.into) })
  })
  // Empty cards (emptyCard.ts): a new one, and painting into one (a transparent picture of its size).
  app.post('/api/p/:pid/cards/empty', async (c) => c.json({ id: newEmpty(P(c), await c.req.json<NewEmpty>()) }))
  app.post('/api/p/:pid/cards/:id/paint-blank', async (c) => c.json(await paintBlank(P(c), c.req.param('id'))))
  // Animation cards (animation.ts): the grid of the version shown, Detect grid, an image as a sheet, Make animation,
  // the sheet edits, and the exports.
  app.post('/api/p/:pid/cards/:id/grid', async (c) => c.json({ grid: setGrid(P(c), c.req.param('id'), (await c.req.json<{ grid: Partial<AnimGrid> }>()).grid ?? {}) }))
  app.post('/api/p/:pid/cards/:id/detect-grid', async (c) => c.json({ grid: await redetectGrid(P(c), c.req.param('id')) }))
  app.post('/api/p/:pid/cards/:id/as-sheet', async (c) => c.json({ id: await useAsSheet(P(c), c.req.param('id')) }))
  app.post('/api/p/:pid/cards/:id/make-animation', async (c) => c.json({ id: makeAnimation(P(c), c.req.param('id'), await c.req.json()) }))
  app.post('/api/p/:pid/cards/:id/align-frames', async (c) => c.json(await alignAnimation(P(c), c.req.param('id'))))
  app.post('/api/p/:pid/cards/:id/animation-edit', async (c) => {
    animationEdit(P(c), c.req.param('id'), await c.req.json())
    return c.json({ ok: true })
  })
  app.get('/api/p/:pid/animation-export', async (c) => {
    const p = P(c)
    const format = (['sheet', 'gif', 'webp', 'frames'] as const).find((f) => f === c.req.query('format')) ?? 'gif'
    const out = await exportAnimation(p, (c.req.query('stacks') ?? '').split(',').filter(Boolean), format)
    if (out.file) {
      const type = format === 'gif' ? 'image/gif' : format === 'webp' ? 'image/webp' : format === 'sheet' ? 'image/png' : 'application/octet-stream'
      return c.body(new Uint8Array(out.file.data), 200, { 'Content-Type': type, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(out.file.name)}` })
    }
    const base = `${p.name.replace(/[^\w-]+/g, '_')}_${format}`
    return c.body(new Uint8Array(out.zip!), 200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${base}.zip"` })
  })
  // Video cards (video.ts): the browser sends the file with a poster it took, and frames it took from it.
  app.post('/api/p/:pid/videos', async (c) => {
    const b = await c.req.parseBody()
    const file = b.file
    const poster = b.poster
    if (!(file instanceof File) || !(poster instanceof File)) throw new Error('Send the video and its poster')
    const num = (v: unknown) => (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined)
    const x = num(b.x), y = num(b.y)
    const id = await importVideo(
      P(c),
      { video: Buffer.from(await file.arrayBuffer()), ext: videoExt(file.type, file.name), name: file.name, poster: Buffer.from(await poster.arrayBuffer()), meta: JSON.parse(String(b.meta ?? '{}')) },
      { at: x != null && y != null ? { x, y } : undefined, into: typeof b.into === 'string' && b.into ? b.into : undefined },
    )
    return c.json({ id })
  })
  app.post('/api/p/:pid/cards/:id/poster', async (c) => {
    const b = await c.req.json<{ png: string; time: number }>()
    return c.json({ image: await setVideoPoster(P(c), c.req.param('id'), decodeDataUrl(b.png), Number(b.time) || 0) })
  })
  app.post('/api/p/:pid/cards/:id/video-range', async (c) => c.json({ meta: setVideoRange(P(c), c.req.param('id'), await c.req.json()) }))
  app.post('/api/p/:pid/cards/:id/extract-frame', async (c) => {
    const b = await c.req.json<{ png: string; time: number }>()
    return c.json({ id: await extractVideoFrame(P(c), c.req.param('id'), decodeDataUrl(b.png), Number(b.time) || 0) })
  })
  app.post('/api/p/:pid/cards/:id/extract-frames', async (c) => {
    const b = await c.req.json<{ png: string; grid: Partial<AnimGrid>; from: number; to: number }>()
    return c.json({ id: await extractVideoFrames(P(c), c.req.param('id'), decodeDataUrl(b.png), b.grid ?? {}, { from: Number(b.from) || 0, to: Number(b.to) || 0 }) })
  })
  app.get('/api/p/:pid/video-export', (c) => {
    const p = P(c)
    const files = videoFiles(p, (c.req.query('stacks') ?? '').split(',').filter(Boolean))
    if (files.length === 1) {
      const f = files[0]
      return c.body(new Uint8Array(f.data), 200, { 'Content-Type': MIME[path.extname(f.name).toLowerCase()] ?? 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}` })
    }
    return c.body(new Uint8Array(zip(files)), 200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${p.name.replace(/[^\w-]+/g, '_')}_videos.zip"` })
  })
  // 3D model cards (model.ts): the browser sends the file with a poster it rendered, new posters and renders.
  app.post('/api/p/:pid/models', async (c) => {
    const b = await c.req.parseBody()
    const file = b.file
    const poster = b.poster
    if (!(file instanceof File) || !(poster instanceof File)) throw new Error('Send the model and its poster')
    const num = (v: unknown) => (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined)
    const x = num(b.x), y = num(b.y)
    const id = await importModel(
      P(c),
      { model: Buffer.from(await file.arrayBuffer()), ext: modelExt(file.type, file.name), name: file.name, poster: Buffer.from(await poster.arrayBuffer()), meta: JSON.parse(String(b.meta ?? '{}')) },
      { at: x != null && y != null ? { x, y } : undefined, into: typeof b.into === 'string' && b.into ? b.into : undefined },
    )
    return c.json({ id })
  })
  app.post('/api/p/:pid/cards/:id/model-poster', async (c) => {
    const b = await c.req.json<{ png: string; camera: Partial<ModelCamera>; stats?: Partial<ModelMeta>; prompt?: string }>()
    const prompt = typeof b.prompt === 'string' && b.prompt.trim() ? b.prompt.trim().slice(0, 40) : undefined
    return c.json({ image: await setModelPoster(P(c), c.req.param('id'), decodeDataUrl(b.png), b.camera ?? {}, b.stats, prompt) })
  })
  app.post('/api/p/:pid/cards/:id/render', async (c) => {
    const b = await c.req.json<{ renders: { png: string; label: string }[] }>()
    return c.json({ ids: await renderModelCards(P(c), c.req.param('id'), (b.renders ?? []).slice(0, 8).map((r) => ({ png: decodeDataUrl(r.png), label: String(r.label ?? 'render').slice(0, 40) }))) })
  })
  // Slide cards (slides.ts): make (a job), page operations, the page files.
  app.post('/api/p/:pid/characters', async (c) => c.json({ queued: await splitCharacter(P(c), await c.req.json()) }))
  app.post('/api/p/:pid/textures', async (c) => c.json(await extractTexture(P(c), await c.req.json())))
  app.post('/api/p/:pid/slides', async (c) => c.json({ id: runMakeSlides(P(c), await c.req.json<MakeSlides>()) }))
  app.post('/api/p/:pid/slides/op', async (c) => {
    const b = await c.req.json<SlidesOp & { stack: string }>()
    return c.json({ id: await slidesOp(P(c), b.stack, b) })
  })
  app.get('/api/p/:pid/slides-export', (c) => {
    const p = P(c)
    const files = slidesFiles(p, (c.req.query('stacks') ?? '').split(',').filter(Boolean))
    if (files.length === 1) {
      const f = files[0]
      return c.body(new Uint8Array(f.data), 200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}` })
    }
    return c.body(new Uint8Array(zip(files)), 200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${p.name.replace(/[^\w-]+/g, '_')}_slides.zip"` })
  })
  app.get('/api/p/:pid/model-export', (c) => {
    const p = P(c)
    const files = modelFiles(p, (c.req.query('stacks') ?? '').split(',').filter(Boolean))
    if (files.length === 1) {
      const f = files[0]
      return c.body(new Uint8Array(f.data), 200, { 'Content-Type': MIME[path.extname(f.name).toLowerCase()] ?? 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}` })
    }
    return c.body(new Uint8Array(zip(files)), 200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${p.name.replace(/[^\w-]+/g, '_')}_models.zip"` })
  })
  // A reply in a chat card (chat.ts): the agent answers with the thread so far and the cards attached to the reply.
  app.post('/api/p/:pid/cards/:id/reply', async (c) => {
    const b = await c.req.json<{ text: string; cards?: string[]; brief?: boolean }>()
    replyInChat(P(c), c.req.param('id'), b.text, Array.isArray(b.cards) ? b.cards.map(String) : [], b.brief === true)
    return c.json({ ok: true })
  })
  // Ask again in a chat whose answer failed (an error, or none written).
  app.post('/api/p/:pid/cards/:id/retry-answer', (c) => {
    retryAnswer(P(c), c.req.param('id'))
    return c.json({ ok: true })
  })
  // A context module an agent proposed in a chat: create it, leave it, or mark it done after it was edited and saved.
  app.post('/api/p/:pid/cards/:id/context-proposal', async (c) => {
    const b = await c.req.json<{ at: number; action: 'create' | 'discard' | 'done'; made?: string }>()
    const id = settleProposal(P(c), c.req.param('id'), Number(b.at), b.action, b.made)
    return c.json({ id, context: await getContext(P(c)) })
  })
  // A card a chat message is about, back on the canvas (chat.ts).
  app.post('/api/p/:pid/cards/:id/restore-ref', async (c) => {
    const b = await c.req.json<{ card: string; image: string }>()
    return c.json({ id: await restoreRef(P(c), c.req.param('id'), String(b.card ?? ''), String(b.image ?? '')) })
  })
  // A tool call the chat agent is waiting on: run it or not (tools.ts).
  app.post('/api/p/:pid/cards/:id/tool-call', async (c) => {
    const b = await c.req.json<{ call: string; allow: boolean }>()
    decideToolCall(P(c), c.req.param('id'), String(b.call ?? ''), b.allow === true)
    return c.json({ ok: true })
  })
  // An empty chat (chat.ts).
  app.post('/api/p/:pid/cards/chat', async (c) => c.json({ id: newChat(P(c)) }))
  // A new chat with the thread up to a message (chat.ts).
  app.post('/api/p/:pid/cards/:id/branch', async (c) => c.json({ id: branchChat(P(c), c.req.param('id'), Number((await c.req.json<{ at: number }>()).at)) }))
  // A vector card's new version (a new card when no stack is given).
  app.post('/api/p/:pid/vector', async (c) => c.json(await saveVector(P(c), await c.req.json<SaveVector>())))
  // Image cards traced into new vector cards (vectorAI.ts).
  app.post('/api/p/:pid/vectorize', async (c) => c.json({ ids: runVectorize(P(c), await c.req.json<VectorizeRequest>()) }))
  // Paint layers of an image version (all of them, pixels only for the changed ones), and Apply: flatten into a version.
  app.post('/api/p/:pid/paint', async (c) => c.json({ paint: await savePaint(P(c), await c.req.json<SavePaint>()) }))
  app.post('/api/p/:pid/paint/apply', async (c) => {
    const b = await c.req.json<{ stack: string; image: string }>()
    return c.json(await applyPaint(P(c), b.stack, b.image))
  })
  app.get('/api/p/:pid/stacks/:sid/history', (c) => c.json({ images: history(P(c), c.req.param('sid')) }))
  app.post('/api/p/:pid/stacks/:sid/active', async (c) => {
    setActive(P(c), c.req.param('sid'), (await c.req.json<{ image: string }>()).image)
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/generate', async (c) => c.json({ ids: await runGenerate(P(c), await c.req.json<GenerateRequest>()) }))
  app.post('/api/p/:pid/variations', async (c) => c.json({ ids: await runVariations(P(c), await c.req.json<VariationRequest>()) }))
  app.post('/api/p/:pid/edit', async (c) => {
    await runEdit(P(c), await c.req.json<EditRequest>())
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/upscale', async (c) => {
    const b = await c.req.json<{ stack: string; factor?: number }>()
    await upscale(P(c), b.stack, b.factor)
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/crop', async (c) => {
    const b = await c.req.json<{ stack: string; box: [number, number, number, number] }>()
    await crop(P(c), b.stack, b.box)
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/crop-version', async (c) => {
    const b = await c.req.json<{ stack: string; image: string; box: Box }>()
    await paintReady(P(c))
    await cropVersion(P(c), b.stack, b.image, b.box)
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/branch', async (c) => {
    const b = await c.req.json<{ stack: string; image: string }>()
    return c.json({ id: await branch(P(c), b.stack, b.image) })
  })
  app.post('/api/p/:pid/rerun', async (c) => {
    const b = await c.req.json<{ stack: string; image: string }>()
    rerun(P(c), b.stack, b.image)
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/reprompt', async (c) => {
    runReprompt(P(c), await c.req.json<RepromptRequest>())
    return c.json({ ok: true })
  })
  app.get('/api/p/:pid/runs', (c) => c.json({ runs: listRuns(P(c).id) }))
  app.post('/api/p/:pid/runs', async (c) => c.json({ id: await startRun(P(c), await c.req.json<StartRun>()) }))
  app.post('/api/p/:pid/runs/:rid/cancel', (c) => {
    cancelRun(P(c).id, Number(c.req.param('rid')))
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/runs/:rid/resolve', async (c) => {
    await resolveRun(P(c).id, Number(c.req.param('rid')), (await c.req.json<{ chosen: string[] }>()).chosen ?? [])
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/agent/plan', async (c) => {
    const b = await c.req.json<{ goal: string; selection?: string[]; at?: { x: number; y: number }; chat?: boolean }>()
    const at = b.at && Number.isFinite(b.at.x) && Number.isFinite(b.at.y) ? { x: b.at.x, y: b.at.y } : undefined
    return c.json(await planFromGoal(P(c), b.goal ?? '', b.selection ?? [], at, b.chat === true))
  })
  // Card pictures as a zip, or a contact sheet (card menu Download, Shift+X).
  app.get('/api/p/:pid/download', async (c) => {
    const p = P(c)
    const ids = (c.req.query('stacks') ?? '').split(',').filter(Boolean)
    const kind = c.req.query('kind') === 'sheet' ? 'sheet' : 'zip'
    const base = `${p.name.replace(/[^\w-]+/g, '_')}_${new Date().toISOString().slice(0, 10)}`
    const format = (['png', 'webp', 'jpg'] as const).find((f) => f === c.req.query('format'))
    const body = kind === 'sheet' ? await contactSheet(p, ids) : await exportZip(p, ids, c.req.query('all') === '1', format)
    return c.body(new Uint8Array(body), 200, {
      'Content-Type': kind === 'sheet' ? 'image/png' : 'application/zip',
      'Content-Disposition': `attachment; filename="${base}${kind === 'sheet' ? '_sheet.png' : '.zip'}"`,
    })
  })
  // Card pictures as separate files, which the page writes into a folder (the Project menu's Export selected): their
  // names, then each file.
  const formatOf = (f?: string) => (['png', 'webp', 'jpg'] as const).find((x) => x === f)
  app.get('/api/p/:pid/export-plan', (c) =>
    c.json({ files: exportPlan(P(c), (c.req.query('stacks') ?? '').split(',').filter(Boolean), c.req.query('all') === '1', formatOf(c.req.query('format'))) }),
  )
  app.get('/api/p/:pid/export-image/:image', async (c) => {
    const format = formatOf(c.req.query('format'))
    const body = await exportData(P(c), c.req.param('image'), format)
    return c.body(new Uint8Array(body), 200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' })
  })
  app.get('/api/p/:pid/purge', (c) => {
    const r = purgeCandidates(P(c))
    return c.json({ images: r.images.length, files: r.files.length, bytes: r.bytes, cards: P(c).stacks({ hidden: true }).filter((s) => s.hidden).length })
  })
  app.post('/api/p/:pid/purge', (c) => c.json(purge(P(c))))
  app.get('/api/p/:pid/archive', (c) => c.json(archive(P(c))))
  app.post('/api/p/:pid/archive/reinsert', async (c) => c.json({ cards: reinsert(P(c), (await c.req.json<{ ids: string[] }>()).ids ?? []) }))
  app.post('/api/p/:pid/sheet', async (c) => c.json({ id: runCardSheet(P(c), await c.req.json<SheetRequest>()) }))
  app.post('/api/p/:pid/composite', async (c) => c.json({ id: await runComposite(P(c), await c.req.json<CompositeRequest>()) }))
  app.get('/api/p/:pid/batches', (c) => c.json({ batches: queue.list(P(c).id) }))
  app.post('/api/p/:pid/batches/:bid/retry', (c) => {
    const p = P(c)
    for (const payload of queue.retryBatch(p.id, Number(c.req.param('bid'))))
      for (const id of [payload.stack, ...((payload.stacks as string[]) ?? [])]) if (typeof id === 'string') p.updateStack(id, { busy: true, error: '', status: 'Queued' })
    p.touch()
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/rename', async (c) => {
    const p = P(c)
    p.rename((await c.req.json<{ name: string }>()).name ?? '')
    p.touch()
    return c.json({ ok: true })
  })

  /** The artist's marks painted onto a card's current image: stored as an annotate version (not made active). */
  app.post('/api/p/:pid/upload', async (c) => {
    const p = P(c)
    const { data, stack } = await c.req.json<{ data: string; stack: string }>()
    const s = p.stack(stack)
    if (!s) throw new NotFound(`No card ${stack}`)
    const img = await p.addImage({ data: decodeDataUrl(data), op: 'annotate', stack: null, parents: s.active_image ? [s.active_image] : [] })
    return c.json({ id: img.id, path: img.file })
  })

  app.post('/api/p/:pid/concept', async (c) => {
    const p = P(c)
    const { data } = await c.req.json<{ name?: string; data: string }>()
    // A new concept is a new version of the concept card.
    const stack = p.conceptStack()
    const img = await p.addImage({ data: decodeDataUrl(data), op: 'import', stack: stack.id, parents: stack.active_image ? [stack.active_image] : [] })
    p.updateStack(stack.id, { active_image: img.id })
    p.setMeta('concept_image', img.id)
    p.touch()
    return c.json({ path: img.file })
  })

  app.post('/api/p/:pid/run', async (c) => {
    const p = P(c)
    const b = await c.req.json<{ action: string; ids?: string[]; boxes?: Box[]; source?: string; text?: string }>()
    const ids = b.ids ?? []
    let queued: number
    if (b.action === 'detect') queued = runDetect(p, b.source)
    else if (b.action === 'describe') queued = runDescribe(p, b.boxes ?? [], b.source)
    else if (b.action === 'extract') queued = runExtract(p, ids, b.text)
    else if (b.action === 'convert') queued = runConvert(p, ids)
    else throw new Error(`Unknown action ${b.action}`)
    return c.json({ queued })
  })

  app.post('/api/p/:pid/cancel', async (c) => {
    const { batch } = await c.req.json<{ batch?: number }>().catch(() => ({ batch: undefined }))
    return c.json({ cancelled: queue.cancel(P(c).id, batch) })
  })
  app.post('/api/p/:pid/stacks/:sid/stop', (c) => c.json({ stopped: queue.stopStack(P(c).id, c.req.param('sid')) }))

  // Unity Link (unity.ts): a card replaces a texture in a Unity project; the editor script there asks for sends and
  // posts the game camera's picture back.
  app.get('/api/unity', (c) => c.json(unityStatus()))
  app.get('/api/unity/next', (c) => c.json(nextForUnity(c.req.query('root') ?? '', { unity: c.req.query('unity'), product: c.req.query('product') })))
  app.post('/api/unity/capture', async (c) =>
    c.json(await landCapture(Buffer.from(await c.req.arrayBuffer()), { id: c.req.query('id') || undefined, root: c.req.query('root') || undefined })))
  app.post('/api/unity/failed', async (c) => {
    const b = await c.req.json<{ id?: string; error?: string }>()
    unityFailed(String(b.id ?? ''), String(b.error ?? 'failed'))
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/cards/:id/unity', async (c) => {
    const b = await c.req.json<{ path?: string | null; auto?: boolean; review?: boolean }>()
    return c.json({ link: await linkToUnity(P(c), c.req.param('id'), b) })
  })
  app.post('/api/p/:pid/cards/:id/unity/send', async (c) => {
    await sendToUnity(P(c), c.req.param('id'))
    return c.json({ ok: true })
  })
  app.post('/api/p/:pid/model3d', async (c) => {
    const b = await c.req.json<{ stacks?: string[]; text?: string; count?: number; views?: boolean }>()
    const p = P(c)
    const queued = b.stacks?.length ? run3dImage(p, b.stacks, { views: b.views }) : run3dText(p, b.text ?? '', { count: b.count })
    return c.json({ queued })
  })
  app.post('/api/p/:pid/views', async (c) => {
    const b = await c.req.json<{ stacks: string[]; sides?: Side[]; quality?: string; model?: string }>()
    return c.json({ queued: makeViews(P(c), b.stacks ?? [], b.sides, { quality: b.quality, model: b.model }) })
  })
  app.post('/api/p/:pid/views/clear', async (c) => {
    const b = await c.req.json<{ stack: string; side?: Side }>()
    clearViews(P(c), b.stack, b.side)
    return c.json({ ok: true })
  })

  app.all('/api/*', (c) => c.json({ error: 'unknown endpoint' }, 404))

  // -- web app --------------------------------------------------------------
  app.get('*', (c) => {
    const index = path.join(WEB_DIST, 'index.html')
    if (!fs.existsSync(index)) return c.text('The web app is not built yet: run "pnpm build" in the AssetStudio folder.', 503)
    let full = path.resolve(WEB_DIST, '.' + decodeURIComponent(c.req.path))
    if (!full.startsWith(WEB_DIST + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) full = index
    const hashed = full.includes(`${path.sep}assets${path.sep}`)
    return c.body(fs.readFileSync(full), 200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
  })

  return { app, injectWebSocket: ws.injectWebSocket }
}
