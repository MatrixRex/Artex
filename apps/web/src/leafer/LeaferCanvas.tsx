/** The board drawn by Leafer (docs/leafer-migration.md, phase 1), shown with ?canvas=leafer. It reads the same board
 *  store and sends the same patches as the tldraw canvas, and offers the same tools: select, pan, marks (pen,
 *  highlighter, arrow, text, sticky note, rectangle, ellipse, eraser), frames (draw, rename, membership), the cards' open
 *  views (double-click: openViews.ts), undo/redo, drop and paste of images, copy/paste/duplicate of marks, and the right-click menu. */
import { useEffect, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import { App, EditorEvent, Frame, PointerEvent, RenderEvent, type IUI } from 'leafer-editor'
import { currentProjectId, setBoardView } from '../lib/api'
import { studio, usePanels, useStudio } from '../studio/store'
import { EditFloat } from '../components/EditMode'
import { dropImageFiles } from '../studio/dropImages'
import type { BoardView, CardMarks } from '../studio/boardView'
import { CardElement, cardPictureUrls } from './card'
import { clearPictures, prunePictures, tierFor } from './pictures'
import { LeaferSync } from './sync'
import { CardOverlays } from './overlay'
import { FrameTitles } from './FrameTitles'
import { DrawControls, KEY_TOOLS, TOOLS, TOOL_NAMES, ToolHint, ToolStrip, VECTOR_HINT } from './Controls'
import { Tools, toolForKey, useTools, type Tool } from './tools'
import { flattenCard, isMark, markText } from './marks'
import { boardActions, hasMarkClipboard, type BoardActions } from './actions'
import { ContextMenu } from './ContextMenu'
import { SelectionToolbar } from './SelectionToolbar'
import { PackBox } from './PackBox'
import { VectorController } from './vector/session'
import { VectorBar, VectorOverlay, VectorStyleBar } from './vector/VectorOverlay'
import { familyOf } from './vector/nextStyle'
import { InContextBar } from '../studio/contextBar'
import { useEdit } from './vector/pathEditor'
import { PaintController } from './paint/controller'
import { PaintCursor } from './paint/PaintControls'
import { closeOpen, openCard, openView, useOpenView } from './openViews'
import type { BoardCtx } from './boardCtx'
import { LiveDriver } from './live'
import { fillFile } from '../kinds/empty'
import { FrameEditDialog } from '../kinds/animation'
import { importVideoFiles } from '../kinds/video'
import { importModelFiles, isModelCompanionFile, isModelFile, MODEL_EXTS } from '../kinds/model'
import { isVideoFile } from '../kinds/videoFrames'
import { modalOpen } from '../components/useModal'
import { smoothZoom } from './smoothZoom'
import { BackToContent } from './BackToContent'
import { afterRender } from './afterRender'
import { CANVAS, SEL } from '../lib/palette'

/** The mounted board (the perf gate drives it). */
export let mountedLeafer: BoardCtx | null = null

/** The board's tool keys: the strip's tools and the ones with a key only (Paint). */
const BOARD_KEYS = [...TOOLS, ...KEY_TOOLS]

const viewKey = (project: string) => `studio.view.leafer.${project}`
const NO_MARKS: CardMarks = { count: 0, text: '', flatten: async () => '', pin: () => {} }

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** Recursively extract all files from dropped FileSystemEntry items (supports dropping a folder of a 3D model + textures). */
async function readDroppedEntries(entries: FileSystemEntry[]): Promise<File[]> {
  const out: File[] = []
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const f = await new Promise<File | null>((res) => (entry as FileSystemFileEntry).file(res, () => res(null)))
      if (f) {
        Object.defineProperty(f, 'relativePath', { value: prefix ? `${prefix}/${f.name}` : f.name, configurable: true })
        out.push(f)
      }
      return
    }
    if (!entry.isDirectory) return
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name
    while (true) {
      const batch = await new Promise<FileSystemEntry[]>((res) => reader.readEntries(res, () => res([])))
      if (!batch.length) break
      for (const child of batch) await walk(child, nextPrefix)
    }
  }
  for (const e of entries) await walk(e, '')
  return out
}

function leaferView(app: App, sync: LeaferSync, tools: Tools, vector: VectorController, paint: PaintController): BoardView {
  const zoomTo = (target: IUI[] | 'fit') => app.tree.zoom(target, { padding: 60 }, false, 0.25 as never)
  return {
    focus(ids, opts = {}) {
      const list = ids.map((id) => sync.cards.get(id)).filter((c): c is CardElement => !!c)
      app.editor.select(list)
      if (opts.zoom !== false && list.length) zoomTo(list)
    },
    focusFrame(id) {
      const f = sync.frames.get(id)
      if (!f) return
      app.editor.select(f)
      zoomTo([f])
    },
    zoomToSelectionOrFit() {
      const open = openView()
      const card = open && sync.cards.get(open.card)
      const list = app.editor.list
      zoomTo(card ? [card] : list.length ? [...list] : 'fit')
    },
    isInteracting: () => app.editor.dragging || tools.busy || vector.busy || paint.busy,
    isEditingText: () => app.editor.innerEditing,
    marksOn(s) {
      const card = sync.cards.get(s.id)
      if (!card?.takesMarks) return NO_MARKS
      const area = card.clip.getBounds('box', 'page')
      const loose = sync.freeShapes().filter((m) => overlaps(m.getBounds('box', 'page'), area))
      const all = [...card.marks.children, ...loose]
      const pin = () => {
        if (!loose.length) return
        sync.history.record(loose, () => loose.forEach((m) => m.dropTo(card.marks)))
        sync.touchLayer(card)
        sync.touchFree()
      }
      return {
        count: all.length,
        text: all.map(markText).map((t) => t.trim()).filter(Boolean).join('; '),
        async flatten() {
          pin()
          return flattenCard(card)
        },
        pin,
      }
    },
    clearMarks(stack) {
      const card = sync.cards.get(stack)
      if (!card || !card.marks.children.length) return
      const list = [...card.marks.children]
      sync.history.record(list, () => list.forEach((m) => m.remove()))
      sync.touchLayer(card)
    },
  }
}

/** A very faint line grid behind the board: minor lines, and a slightly stronger one every 5th. Drawn by CSS (no canvas
 *  work); the cell grows 5x when it gets too dense on screen, so zooming out never turns it into a haze. */
const GRID_MINOR = CANVAS.gridMinor
const GRID_MAJOR = CANVAS.gridMajor
const GRID_IMAGE = [
  `linear-gradient(to right, ${GRID_MAJOR} 1px, transparent 1px)`,
  `linear-gradient(to bottom, ${GRID_MAJOR} 1px, transparent 1px)`,
  `linear-gradient(to right, ${GRID_MINOR} 1px, transparent 1px)`,
  `linear-gradient(to bottom, ${GRID_MINOR} 1px, transparent 1px)`,
].join(',')
const GRID_CELL = 40

function syncGrid(el: HTMLElement, app: App) {
  const l = app.tree.zoomLayer
  const s = l.scaleX || 1
  let cell = GRID_CELL * s
  // A view with no size (a hidden window) can leave the zoom at 0 or below: no grid then.
  if (!(cell > 0)) return
  while (cell < 16) cell *= 5
  const major = cell * 5
  const size = `${major}px ${major}px, ${major}px ${major}px, ${cell}px ${cell}px, ${cell}px ${cell}px`
  const pos = `${l.x ?? 0}px ${l.y ?? 0}px`
  if (el.style.backgroundSize !== size) el.style.backgroundSize = size
  if (el.style.backgroundPosition !== pos) el.style.backgroundPosition = pos
}

/** A double-click away from the open card (and what sticks out of an open vector card). Not while a vector drawing
 *  tool is on: it draws past the artboard too. */
function outsideOpen(b: BoardCtx, id: string, e: PointerEvent) {
  const tool = useTools.getState().tool
  if (b.vector.card && (familyOf(tool) || (b.vector.editor.target && b.vector.editor.mode === 'pen'))) return false
  const page = e.getPagePoint()
  if (b.vector.card?.stack.id === id) return !b.vector.overCardAt(page)
  const r = b.sync.cards.get(id)?.getBounds('box', 'page')
  return !!r && !(page.x >= r.x && page.y >= r.y && page.x <= r.x + r.width && page.y <= r.y + r.height)
}

function typing() {
  const a = document.activeElement as HTMLElement | null
  return !!a && (a.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName))
}


export function LeaferCanvas({ projectId }: { projectId: string }) {
  const wrap = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const [mounted, setMounted] = useState<(BoardCtx & { actions: BoardActions }) | null>(null)
  const [dropping, setDropping] = useState(false)

  useEffect(() => {
    const app = new App({
      view: host.current!,
      // Transparent: the grid behind it is the host's CSS background (syncGrid).
      fill: 'transparent',
      tree: { type: 'design', zoom: { min: 0.05, max: 8 } },
      sky: {},
      // keyEvent off: arrow keys and the rest are ours (one undo step each).
      // Figma's selection: a 1 px blue box with small white square corner handles.
      editor: { rotateable: false, skewable: false, keyEvent: false, stroke: SEL, strokeWidth: 1, pointFill: CANVAS.fg, pointSize: 7, pointRadius: 1 },
    })
    let bump = 0
    const onMarks = () => (bump ||= requestAnimationFrame(() => {
      bump = 0
      studio.set({ marksRev: studio.get().marksRev + 1 })
    }))
    const sync = new LeaferSync(app, (e) => studio.set({ error: e }), onMarks)
    const tools = new Tools(app, sync)
    const vector = new VectorController(app, sync, tools)
    const paint = new PaintController(app, sync, tools)
    const live = new LiveDriver(app, sync)
    const board = studio.get().board
    if (board) sync.reconcile(board)

    // Camera: where this project was left, or fit the board.
    try {
      const v = JSON.parse(localStorage.getItem(viewKey(projectId)) ?? 'null')
      if (v && [v.x, v.y, v.s].every(Number.isFinite) && v.s > 0) app.tree.zoomLayer.set({ x: v.x, y: v.y, scaleX: v.s, scaleY: v.s })
      else if (board?.stacks.length) app.tree.zoom('fit', { padding: 60 })
    } catch {
      /* storage unavailable */
    }
    let saveTimer: ReturnType<typeof setTimeout> | null = null
    const saveView = () => {
      saveTimer = null
      const l = app.tree.zoomLayer
      try {
        localStorage.setItem(viewKey(projectId), JSON.stringify({ x: l.x, y: l.y, s: l.scaleX }))
      } catch {
        /* storage unavailable */
      }
    }
    const moveIds = app.tree.on_(['move', 'zoom'], () => (saveTimer ||= setTimeout(saveView, 300)))
    // The server places new cards in view (layout.ts), so it hears where the view is with each request.
    const tellView = () => {
      const { width, height } = app.tree.canvas.bounds
      // The prompt bar floats over the bottom of the board: what is under it is not in view.
      const top = host.current!.getBoundingClientRect().top
      let bottom = height
      for (const el of document.querySelectorAll('[data-covers-board]')) {
        const y = el.getBoundingClientRect().top - top
        if (y > height / 2) bottom = Math.min(bottom, y)
      }
      const a = app.tree.getPagePoint({ x: 0, y: 0 })
      const b = app.tree.getPagePoint({ x: width, y: bottom })
      setBoardView(width > 0 && height > 0 ? { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y } : null)
    }
    tellView()
    const viewIds = app.tree.on_(RenderEvent.END, tellView)
    const gridIds = app.tree.on_(RenderEvent.END, () => syncGrid(host.current!, app))
    syncGrid(host.current!, app)
    // Prune off-screen full/thumb bitmaps shortly after panning or zooming stops so only the working set stays in RAM.
    let pruneTimer: ReturnType<typeof setTimeout> | undefined
    const pruneOffscreen = () => {
      pruneTimer = undefined
      const view = app.tree.canvas.bounds
      if (view.width <= 0 || view.height <= 0) return
      const dpr = app.pixelRatio || window.devicePixelRatio || 1
      const keep = new Set<string>()
      for (const card of sync.cards.values()) {
        if (!card.visible) continue
        const b = card.worldBoxBounds
        if (b.x > view.width || b.y > view.height || b.x + b.width < 0 || b.y + b.height < 0) continue
        const tier = tierFor(Math.max(b.width, b.height) * dpr)
        for (const u of cardPictureUrls(card.stack, tier)) keep.add(u)
      }
      prunePictures(keep, ['full', 'thumb'])
    }
    const schedulePrune = () => {
      if (pruneTimer) clearTimeout(pruneTimer)
      pruneTimer = setTimeout(pruneOffscreen, 2000)
    }
    const pruneIds = app.tree.on_(RenderEvent.END, schedulePrune)

    // Canvas selection → store.
    app.editor.on(EditorEvent.SELECT, () => {
      if (tools.holdsSelection) return
      const ids = app.editor.list.filter((u): u is CardElement => u instanceof CardElement).map((c) => c.stack.id)
      const cur = studio.get().selected
      if (ids.length !== cur.length || ids.some((id, i) => id !== cur[i])) studio.set({ selected: ids })
    })

    const b: BoardCtx = { app, sync, tools, vector, paint }
    // Double-click a card: its kind's open view (openViews.ts; Image edit crops, Vector edit opens the document). The
    // open view has it first (a path's points in an open vector card, two dabs while painting).
    const tapIds = app.on_(PointerEvent.DOUBLE_TAP, (e: PointerEvent) => {
      const now = openView()
      // Points being edited have it first, wherever it lands: off the path it only leaves point editing (the card
      // stays open; another double-click outside leaves that).
      if (vector.editor.target) return void vector.doubleTap(e)
      // Outside the open card: out of it (into the card there, when that one opens).
      if (now && outsideOpen(b, now.card, e)) {
        const page = e.getPagePoint()
        const hit = sync.anyCardAt(page.x, page.y)
        if (!hit || !openCard(b, hit)) closeOpen(b)
        return
      }
      if (now?.view.doubleTap?.(b, e)) return
      if (!now && useTools.getState().tool === 'paint') return
      let t: IUI | null | undefined = e.target as IUI
      if (t && isMark(t)) return
      if (t instanceof Frame && t.data?.collapsed) {
        sync.toggleFolder(t, false)
        return
      }
      while (t && !(t instanceof CardElement)) t = t.parent
      if (t instanceof CardElement) openCard(b, t)
    })

    // Server board → canvas.
    const unsub = useStudio.subscribe((s, prev) => {
      if (s.board && s.board !== prev.board) sync.reconcile(s.board)
    })

    const actions = boardActions(app, sync)
    const zoom = smoothZoom(app)
    const selection = () => [...app.editor.list]
    const onKey = (e: KeyboardEvent) => {
      if (typing() || app.editor.innerEditing || modalOpen()) return
      if (openView()?.view.onKey?.(b, e) || vector.onKey(e) || paint.onKey(e)) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      let handled = true
      const onlyMarks = selection().length > 0 && selection().every(isMark)
      if (mod && key === 'z' && !e.shiftKey) actions.undo()
      else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) actions.redo()
      else if (mod && key === 'a') actions.selectAll()
      else if (mod && key === 'd') actions.duplicate()
      // Also keeps the browser's print dialog off the board when there is nothing to pack.
      else if (mod && key === 'p' && !e.shiftKey && !e.altKey) actions.pack()
      else if (mod && (key === '=' || key === '+' || key === '-')) zoom.zoomBy(key === '-' ? 1 / 1.25 : 1.25)
      // Marks copied here paste back on the key press (no paste event needed; images still come through onPaste).
      else if (mod && key === 'v' && hasMarkClipboard()) void actions.paste()
      else if (mod && key === 'x' && selection().length) actions.cut()
      else if (mod && key === 'c' && onlyMarks) actions.copy()
      // Cards: Ctrl+C copies the image (studio/copyImage.ts) and Shortcuts remembers the cards.
      else if (mod) handled = false
      else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!app.editor.list.length) return
        sync.deleteSelection()
      } else if (e.key === 'Escape') {
        if (useTools.getState().tool !== 'select') tools.set('select')
        else app.editor.cancel()
      } else if (e.shiftKey && e.code === 'Digit0') {
        zoom.stop()
        actions.zoomBy(1 / (app.tree.zoomLayer.scaleX || 1))
      }
      else if (e.shiftKey && e.code === 'Digit1') app.tree.zoom('fit', { padding: 60 }, false, 0.25 as never)
      else if (e.shiftKey && e.code === 'Digit2' && app.editor.list.length) app.tree.zoom([...app.editor.list], { padding: 60 }, false, 0.25 as never)
      else if (!e.shiftKey && !e.altKey && e.code === 'KeyF') actions.zoomToSelection()
      else if (e.key.startsWith('Arrow') && app.editor.list.length) {
        const d = e.shiftKey ? 10 : 1
        const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0
        const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0
        const list = selection()
        sync.history.record(list, () => list.forEach((u) => u.set({ x: (u.x ?? 0) + dx, y: (u.y ?? 0) + dy })))
        list.forEach((u) => sync.touch(u))
      } else {
        // In an open card only its view's tools answer to letters (the board's other tool keys do nothing there).
        const strip = openView()?.view.strip
        const t = toolForKey(e, strip?.tools ?? BOARD_KEYS)
        if (t) strip ? strip.pick(b, t.id) : tools.set(t.id as Tool)
        else handled = !!strip && !!toolForKey(e, BOARD_KEYS)
      }
      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    addEventListener('keydown', onKey)
    // Files dropped on the canvas (including folders with 3D models + textures), or pasted while nothing is being typed;
    // marks copied here paste back.
    const el = wrap.current!
    let dragDepth = 0
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files')
    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepth++
      if (dragDepth === 1) setDropping(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0) setDropping(false)
    }
    // .svg files become vector cards (or go into the open one: vector/svgImport.ts); other images become image cards.
    const isSvg = (f: File) => f.type === 'image/svg+xml' || /\.svg$/i.test(f.name)
    const takeFiles = async (files: File[], at: { x: number; y: number }, dropped: boolean) => {
      let handled = false
      // Dropped on an empty card: the first file (or first 3D model with its companions) becomes its content.
      const hit = dropped ? sync.anyCardAt(at.x, at.y) : null
      if (hit?.stack.kind === 'empty' && files.length) {
        const firstModel = files.find(isModelFile)
        if (firstModel) {
          handled = true
          const companions = files.filter((f) => f !== firstModel)
          const consumed = (await importModelFiles([firstModel], { x: hit.stack.x, y: hit.stack.y }, hit.stack.id, companions)) ?? new Set<File>()
          files = companions.filter((f) => !consumed.has(f) && !isModelCompanionFile(f))
        } else {
          handled = true
          const [first, ...more] = files
          void fillFile(hit.stack.id, first)
          files = more
        }
      }
      // Videos become video cards (kinds/video.tsx: the browser takes the poster).
      const videos = files.filter(isVideoFile)
      if (videos.length) {
        handled = true
        void importVideoFiles(videos, at)
      }
      // 3D models (.glb, .gltf, .fbx, .obj, .stl, .ply, .dae, .usdz, .3mf) become 3D model cards, consuming any
      // dropped companion .mtl / .bin / texture files so they are not also imported as loose image cards.
      const models = files.filter(isModelFile)
      let consumed = new Set<File>()
      if (models.length) {
        handled = true
        const companions = files.filter((f) => !isModelFile(f) && !isVideoFile(f))
        consumed = await importModelFiles(models, at, undefined, companions)
      }
      files = files.filter((f) => !isVideoFile(f) && !isModelFile(f) && !consumed.has(f) && !(models.length && isModelCompanionFile(f)))
      const svgs = files.filter(isSvg)
      if (svgs.length) {
        handled = true
        void vector.importFiles(svgs, dropped ? at : vector.doc ? null : at)
      }
      const images = files.filter((f) => !isSvg(f) && f.type.startsWith('image/'))
      if (images.length) {
        handled = true
        void dropImageFiles(images, at)
      }
      if (!handled && dropped && files.length) {
        studio.set({ error: `Cannot import ${files[0].name}. Supported: images, SVG, MP4/WebM, and 3D models (${MODEL_EXTS.join(', ')})` })
      }
    }
    const onDrop = (e: DragEvent) => {
      e.preventDefault()
      dragDepth = 0
      setDropping(false)
      const at = app.getPagePointByClient(e)
      const items = [...(e.dataTransfer?.items ?? [])]
      const entries = items.map((i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x)
      const directFiles = [...(e.dataTransfer?.files ?? [])]
      if (entries.some((en) => en.isDirectory)) {
        void readDroppedEntries(entries).then((files) => {
          if (files.length) void takeFiles(files, at, true)
        })
      } else if (directFiles.length) {
        void takeFiles(directFiles, at, true)
      }
    }
    const onPaste = (e: ClipboardEvent) => {
      if (typing() || app.editor.innerEditing) return
      // Copied marks were pasted on the key press already.
      if (hasMarkClipboard()) return e.preventDefault()
      const files = [...(e.clipboardData?.files ?? [])]
      if (!files.length) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      void takeFiles(files, app.getPagePointByClient({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }), false)
    }
    el.addEventListener('dragenter', onDragEnter)
    el.addEventListener('dragover', onDragOver)
    el.addEventListener('dragleave', onDragLeave)
    el.addEventListener('drop', onDrop)
    addEventListener('paste', onPaste)

    studio.set({ view: leaferView(app, sync, tools, vector, paint) })
    setMounted({ ...b, actions })
    mountedLeafer = b
    // For checking from the console while developing.
    if (import.meta.env.DEV) (window as unknown as { leafer?: unknown }).leafer = { app, sync, tools, vector, paint, live }
    return () => {
      removeEventListener('keydown', onKey)
      removeEventListener('paste', onPaste)
      el.removeEventListener('dragenter', onDragEnter)
      el.removeEventListener('dragover', onDragOver)
      el.removeEventListener('dragleave', onDragLeave)
      el.removeEventListener('drop', onDrop)
      app.tree.off_(moveIds)
      app.tree.off_(viewIds)
      setBoardView(null)
      app.tree.off_(gridIds)
      app.tree.off_(pruneIds)
      if (pruneTimer) clearTimeout(pruneTimer)
      app.off_(tapIds)
      zoom.dispose()
      if (saveTimer) clearTimeout(saveTimer)
      saveView()
      unsub()
      vector.dispose()
      paint.dispose()
      live.dispose()
      tools.dispose()
      sync.dispose()
      clearPictures()
      studio.set({ view: null })
      mountedLeafer = null
      app.destroy()
    }
  }, [projectId])

  // Store selection → canvas (Layers, the Inspector, recipes select cards too).
  const selected = useStudio((s) => s.selected)
  useEffect(() => {
    if (!mounted) return
    const { app, sync } = mounted
    const now = app.editor.list.filter((u): u is CardElement => u instanceof CardElement).map((c) => c.stack.id)
    if (now.length === selected.length && now.every((id, i) => id === selected[i])) return
    // Marks selected on their own stay selected (the store only knows cards).
    if (!selected.length && app.editor.list.some(isMark)) return
    app.editor.select(selected.map((id) => sync.cards.get(id)).filter((c): c is CardElement => !!c))
  }, [selected, mounted])

  return (
    <div ref={wrap} className="relative h-full w-full overflow-hidden">
      {/* Leafer makes its host position: relative, so it is sized by h-full, not inset. */}
      <div ref={host} className="h-full w-full bg-canvas" style={{ backgroundImage: GRID_IMAGE }} data-project={currentProjectId()} />
      {dropping && (
        <div className="pointer-events-none absolute inset-2 z-(--z-ui) grid place-items-center rounded-pop border-2 border-dashed border-sel bg-sel/10">
          <div className="material-pop flex items-center gap-2 px-4 py-3 text-body font-medium text-fg">
            <Upload className="size-4 text-sel-fg" />
            <span>Drop to import onto canvas</span>
            <span className="text-caption font-normal text-fg-muted">Images, SVG, video, or 3D models</span>
          </div>
        </div>
      )}
      {mounted && <FrameTitles app={mounted.app} sync={mounted.sync} />}
      {mounted && <CardOverlays app={mounted.app} sync={mounted.sync} />}
      {mounted && <OpenFade b={mounted} />}
      {mounted && <ToolStrip b={mounted} />}
      {mounted && <BarContent b={mounted} />}
      {mounted && <SelectionToolbar app={mounted.app} sync={mounted.sync} tools={mounted.tools} />}
      {mounted && <PackBox app={mounted.app} sync={mounted.sync} actions={mounted.actions} />}
      {mounted && <ContextMenu app={mounted.app} sync={mounted.sync} actions={mounted.actions} vector={mounted.vector} />}
      {mounted && <VectorOverlay app={mounted.app} vector={mounted.vector} />}
      {mounted && <PaintCursor app={mounted.app} paint={mounted.paint} />}
      {mounted && <OpenOverlay b={mounted} />}
      {mounted && <FrameEditDialog />}
      {mounted && <BackToContent app={mounted.app} />}
    </div>
  )
}

/** While a card is open in Image or Vector edit the rest of the board is faded: a dark sheet with a hole where the card
 *  is on screen (with what sticks out of an open vector card), measured again after every board render. */
function OpenFade({ b }: { b: BoardCtx }) {
  const open = useOpenView()
  const id = open && (open.view.id === 'image' || open.view.id === 'vector') ? open.card : null
  const [hole, setHole] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  useEffect(() => {
    if (!id) return setHole(null)
    return afterRender(b.app, () => {
      const card = b.sync.cards.get(id)
      if (!card) return setHole(null)
      const r = card.worldBoxBounds
      let x0 = r.x, y0 = r.y, x1 = r.x + r.width, y1 = r.y + r.height
      if (b.vector.card === card)
        for (const c of b.vector.doc?.children ?? []) {
          const o = c.getBounds('render', 'world')
          x0 = Math.min(x0, o.x), y0 = Math.min(y0, o.y), x1 = Math.max(x1, o.x + o.width), y1 = Math.max(y1, o.y + o.height)
        }
      const n = { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) }
      setHole((p) => (p && p.x === n.x && p.y === n.y && p.w === n.w && p.h === n.h ? p : n))
    })
  }, [id, b])
  if (!id || !hole) return null
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute rounded-inner" style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h, boxShadow: `0 0 0 100000px ${CANVAS.scrim}` }} />
    </div>
  )
}

/** The open view's own DOM over the board (Image edit's crop handles); and in an edit mode (a view with layers), the
 *  layers and the Inspector floating over the canvas while their sidebar is hidden. */
function OpenOverlay({ b }: { b: BoardCtx }) {
  const view = useOpenView()?.view
  const panels = usePanels()
  if (!view) return null
  const { overlay: Overlay, layers: Layers, inspector: Inspector } = view
  return (
    <>
      {Overlay && <Overlay b={b} />}
      {Layers && !panels.left && (
        <EditFloat side="left">
          <Layers shown />
        </EditFloat>
      )}
      {Layers && Inspector && !panels.right && (
        <EditFloat side="right">
          <Inspector />
        </EditFloat>
      )}
    </>
  )
}

/** What the context bar shows: the open view's bar (Image edit's options, the open vector card's tools and style), or
 *  points being edited, or a vector tool's style on the board, or the mark options, or the tool's name and hint. */
function BarContent({ b }: { b: BoardCtx }) {
  const Open = useOpenView()?.view.bar
  const points = useEdit((s) => s.open)
  const tool = useTools((s) => s.tool)
  if (Open) {
    return (
      <InContextBar>
        <Open b={b} />
      </InContextBar>
    )
  }
  if (points) {
    return (
      <InContextBar>
        <VectorBar vector={b.vector} />
      </InContextBar>
    )
  }
  if (familyOf(tool)) {
    return (
      <InContextBar>
        <span className="shrink-0 text-fg-2">{TOOL_NAMES[tool]}</span>
        <VectorStyleBar vector={b.vector} />
        <span className="ml-2 truncate text-fg-faint">{VECTOR_HINT}</span>
      </InContextBar>
    )
  }
  return (
    <InContextBar>
      <DrawControls app={b.app} sync={b.sync} fallback={<ToolHint />} />
    </InContextBar>
  )
}
