/** 3D model card (docs/card-system.md §3.6): a .glb / .gltf shown on the board as its poster, a render. Double-click
 *  opens the 3D view over the card (three.js, loaded only then: kinds/model3d.ts), where it was last left: orbit, pan,
 *  zoom, Reset to the saved view, lighting, Lit / Shaded / Unlit and a background, over a faint floor grid at the pivot; Render makes an image card from the view (1024 or 2048), Render views the front / left / back / right
 *  turnaround as image cards, Set poster makes the view the board picture (camera, lighting, shading and background, without the grid), and so does leaving the view looking otherwise than the poster (a version named View); it opens looking as its poster was rendered. A generated model lands
 *  as one of these (beside its image card, when made from one), and the browser renders its poster. */
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { Box, Camera, Image as ImageIcon, RotateCcw, Rotate3d, Sparkles } from 'lucide-react'
import { afterRender } from '../leafer/afterRender'
import { api, fileUrl } from '../lib/api'
import { DEFAULT_MODEL_LOOK, modelMeta, type BoardStack, type CavityType, type ModelCamera, type ModelLook } from '../lib/types'
import { PanelHeader, Section, Segmented, SliderField } from '../components/ui'
import { usePopover } from '../components/usePopover'
import { attempt, notify, studio, useStudio } from '../studio/store'
import { BarSep } from '../studio/contextBar'
import type { BoardCtx } from '../leafer/boardCtx'
import type { CardAction } from '../studio/CardActions'
import type { KindActions, KindView, OpenView, OverlayBox } from './types'
import type { Backdrop, Lighting, Shading, Viewer } from './model3d'
import { CANVAS } from '../lib/palette'

const metaOf = (s: BoardStack) => modelMeta(s.image?.media)
const srcOf = (s: BoardStack) => {
  const f = s.image?.media?.files.model
  return f ? fileUrl(f) : ''
}

/** three.js and the loaders, fetched the first time a model is needed. */
const three = () => import('./model3d')

export const MODEL_EXTS = ['.glb', '.gltf', '.fbx', '.obj', '.stl', '.ply', '.dae', '.usdz', '.3mf'] as const
export const MODEL_ACCEPT = [...MODEL_EXTS, '.mtl', '.bin', 'model/gltf-binary', 'model/gltf+json'].join(',')
const MODEL_RE = /\.(glb|gltf|fbx|obj|stl|ply|dae|usdz|3mf)$/i
const MODEL_MIME = new Set(['model/gltf-binary', 'model/gltf+json', 'model/obj', 'model/stl', 'model/vnd.usdz+zip'])

export const isModelFile = (f: File) => MODEL_RE.test(f.name) || MODEL_MIME.has(f.type)
export const isModelCompanionFile = (f: File) => /\.(mtl|bin|tga|bmp)$/i.test(f.name)

function dataUrlToBlob(url: string): Blob {
  const [head, body] = url.split(',', 2)
  const mime = head.match(/data:([^;]+)/)?.[1] ?? 'image/png'
  const bin = atob(body)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return new Blob([out], { type: mime })
}

/** Models dropped or imported: one model card each (the first into `into`, an empty card), each converted to .glb when
 *  needed with a poster rendered here. Returns companion files consumed by the loaders (textures, .mtl, .bin). */
export async function importModelFiles(files: File[], at: { x: number; y: number }, into?: string, companions: File[] = []): Promise<Set<File>> {
  const models = files.filter(isModelFile)
  const consumed = new Set<File>()
  if (!models.length) return consumed
  const t = await three()
  for (const [i, f] of models.entries()) {
    notify(`Importing ${f.name}…`)
    await attempt(async () => {
      const { scene, stats, glbFile, usedCompanions } = await t.loadModelFile(f, companions).catch((e) => {
        const hint = /\.gltf$/i.test(f.name)
          ? ' (drop the .gltf together with its .bin and textures, or drop its folder, or use .glb)'
          : /\.obj$/i.test(f.name)
            ? ' (drop its .mtl and textures together to keep materials)'
            : ''
        throw new Error(`Could not read ${f.name}${hint}: ${(e as Error).message}`)
      })
      for (const c of usedCompanions) consumed.add(c)
      const camera = t.frameCamera(scene, 1)
      const poster = dataUrlToBlob(t.renderPng(scene, 1024, 1024, { camera }))
      return api.addModel(glbFile, poster, t.metaOf(stats, camera), { x: at.x + i * 360, y: at.y }, i === 0 ? into : undefined)
    }, `Imported ${f.name}`)
  }
  return consumed
}

/** Pick 3D model file(s) from disk (with optional companion .mtl / .bin / textures) and import at `at`. */
export function pickModelFiles(at: { x: number; y: number }, into?: string) {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.accept = `${MODEL_ACCEPT},image/png,image/jpeg,image/webp`
  input.onchange = () => {
    const picked = [...(input.files ?? [])]
    if (!picked.length) return
    const models = picked.filter(isModelFile)
    if (!models.length) {
      studio.set({ error: `Pick a 3D model file (${MODEL_EXTS.join(', ')})` })
      return
    }
    const companions = picked.filter((f) => !isModelFile(f))
    void importModelFiles(models, at, into, companions)
  }
  input.click()
}

/** Renders off screen from the saved camera (the menu's Render and Render views; the 3D view renders from its own). */
async function renderSaved(s: BoardStack, w: number, h: number, cameras: (c: ModelCamera) => { label: string; camera: ModelCamera }[]) {
  const t = await three()
  const { scene } = await t.loadModel(srcOf(s))
  const base = metaOf(s)?.camera ?? t.frameCamera(scene, w / h)
  const look = metaOf(s)?.look
  return cameras(base).map((c) => ({ label: c.label, png: t.renderPng(scene, w, h, { camera: c.camera, lighting: look?.lighting, backdrop: look?.backdrop, cavity: look?.cavity, cavityType: look?.cavityType }) }))
}

const render = (s: BoardStack, size: number) =>
  attempt(async () => api.renderModel(s.id, await renderSaved(s, size, size, (c) => [{ label: 'render', camera: c }])), 'Rendering')

const renderViews = (s: BoardStack) =>
  attempt(async () => {
    const t = await three()
    return api.renderModel(s.id, await renderSaved(s, 1024, 1024, (c) => t.sideCameras(c).map((x) => ({ label: x.side, camera: x.camera }))))
  }, 'Rendering the views')

/** A generated model has a stand-in poster: render a real one, once a session per version. */
const autoPostered = new Set<string>()
async function autoPoster(s: BoardStack) {
  const img = s.image
  if (!img || autoPostered.has(img.id)) return
  autoPostered.add(img.id)
  const t = await three()
  const { scene, stats } = await t.loadModel(srcOf(s))
  const camera = t.frameCamera(scene, 1)
  await api.setModelPoster(s.id, t.renderPng(scene, 1024, 1024, { camera }), camera, stats)
}

// -- the 3D view (the open view) -----------------------------------------------------------------------------------------

const useModelView = create<{ card: string | null; viewer: Viewer | null; lighting: Lighting; shading: Shading; backdrop: Backdrop; cavity: number; cavityType: CavityType; size: number }>(() => ({
  card: null, viewer: null, lighting: 'studio', shading: 'lit', backdrop: 'transparent', cavity: DEFAULT_MODEL_LOOK.cavity ?? 0.5, cavityType: DEFAULT_MODEL_LOOK.cavityType ?? 'both', size: 1024,
}))

/** Where the 3D view was last left on a card, so it opens there again (kept per machine). */
const lastViewKey = (card: string) => `studio.modelView.${card}`
function lastView(card: string): ModelCamera | null {
  try {
    return JSON.parse(localStorage.getItem(lastViewKey(card)) ?? 'null')
  } catch {
    return null
  }
}
function keepView(card: string, c: ModelCamera) {
  try {
    localStorage.setItem(lastViewKey(card), JSON.stringify(c))
  } catch {
    /* not kept: it opens at the saved view */
  }
}

/** Whether the camera is somewhere else than `a` (beyond a hair, relative to its distance from the target). */
function moved(a: ModelCamera, b: ModelCamera) {
  const d = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
  const eps = Math.max(1e-6, d(a.position, a.target) * 1e-3)
  return d(a.position, b.position) > eps || d(a.target, b.target) > eps || Math.abs(a.fov - b.fov) > 0.01
}

/** How a card's poster was rendered (older posters: Lit, Studio, no background). */
const lookOf = (card: string): ModelLook => {
  const s = studio.get().stacks[card]
  return { ...DEFAULT_MODEL_LOOK, ...(s ? metaOf(s)?.look : undefined) }
}
const lookNow = (v: Viewer): ModelLook => ({ lighting: v.lighting, shading: v.shading, backdrop: v.backdrop, cavity: v.cavity, cavityType: v.cavityType })
const sameLook = (a: ModelLook, b: ModelLook) =>
  a.lighting === b.lighting && a.shading === b.shading && a.backdrop === b.backdrop && Math.abs((a.cavity ?? 0.5) - (b.cavity ?? 0.5)) < 0.005 && (a.cavityType ?? 'both') === (b.cavityType ?? 'both')

const closeView = () => useModelView.setState({ card: null })

const modelOpen: OpenView = {
  id: 'model',
  label: '3D view',
  hint: 'Orbit the model, render it, set its poster (double-click)',
  icon: Rotate3d,
  toolbar: true,
  useCard: () => useModelView((s) => s.card),
  card: () => useModelView.getState().card,
  opens: (_b, card) => !!metaOf(card.stack),
  enter: (b, card) => {
    useModelView.setState({ card: card.stack.id })
    b.app.editor.select(card)
  },
  exit: closeView,
  bar: ModelBar,
  inspector: ModelInspector,
  overlay: ModelOverlay,
  onKey(_b, e) {
    if (!useModelView.getState().card) return false
    if (e.key === 'Escape') return closeView(), true
    if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey) return useModelView.getState().viewer?.reset(), true
    return false
  },
  doubleTap: () => true,
}

/** The model's viewport over the card where it is on screen (measured after every board render). */
function ModelOverlay({ b }: { b: BoardCtx }) {
  const id = useModelView((s) => s.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  const card = id ? b.sync.cards.get(id) : undefined
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!card) return setBox(null)
    return afterRender(b.app, () => {
      const r = card.worldBoxBounds
      setBox((p) => (p && p.x === r.x && p.y === r.y && p.w === r.width && p.h === r.height ? p : { x: r.x, y: r.y, w: r.width, h: r.height }))
    })
  }, [card, b])
  // The viewer: made once the canvas is there, kept while the card is open.
  const src = s ? srcOf(s) : ''
  const camera = s ? metaOf(s)?.camera : undefined
  useEffect(() => {
    if (!src || !canvas.current) return
    let viewer: Viewer | null = null
    let gone = false
    setError('')
    void (async () => {
      try {
        const t = await three()
        const { scene } = await t.loadModel(src)
        if (gone || !canvas.current) return
        const c = canvas.current
        viewer = new t.Viewer(c, scene, camera ?? null, lastView(id!))
        // It opens looking as the poster was rendered.
        const { lighting, shading, backdrop, cavity = DEFAULT_MODEL_LOOK.cavity ?? 0.5, cavityType = DEFAULT_MODEL_LOOK.cavityType ?? 'both' } = lookOf(id!)
        useModelView.setState({ lighting, shading, backdrop, cavity, cavityType })
        viewer.setLighting(lighting)
        viewer.setShading(shading)
        viewer.setCavity(cavity)
        viewer.setCavityType(cavityType)
        const v = viewer
        v.controls.addEventListener('end', () => keepView(id!, v.cameraNow()))
        viewer.setBackdrop(backdrop)
        viewer.resize(c.clientWidth, c.clientHeight)
        useModelView.setState({ viewer })
      } catch (e) {
        setError((e as Error).message)
      }
    })()
    return () => {
      gone = true
      if (viewer) {
        const now = viewer.cameraNow()
        keepView(id!, now)
        // Left looking otherwise than the poster (camera, lighting, shading or background): that view becomes the board
        // picture as it was on screen, without the grid, so the card does not snap back (a new version, as Set poster).
        const saved = metaOf(studio.get().stacks[id!] ?? ({} as BoardStack))?.camera
        const look = lookNow(viewer)
        if (!saved || moved(saved, now) || !sameLook(lookOf(id!), look)) {
          const png = viewer.renderAt(1024, 1024, now)
          void attempt(() => api.setModelPoster(id!, png, now, { look }, 'View'), 'Keeping the view')
        }
      }
      viewer?.dispose()
      useModelView.setState({ viewer: null })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, !!box])
  const viewer = useModelView((st) => st.viewer)
  useEffect(() => {
    if (viewer && box) viewer.resize(box.w, box.h)
  }, [viewer, box?.w, box?.h])
  if (!box || !s) return null
  return (
    <div
      className="checker absolute z-(--z-ui) overflow-hidden rounded-pop ring-1 ring-sel"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      data-model-view
    >
      <canvas ref={canvas} className="size-full" />
      {!viewer && <div className="absolute inset-0 grid place-items-center text-callout text-fg-muted">{error || 'Loading the model…'}</div>}
    </div>
  )
}

/** The context bar in the 3D view. */
function ModelBar() {
  const id = useModelView((s) => s.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  const viewer = useModelView((st) => st.viewer)
  const lighting = useModelView((st) => st.lighting)
  const shading = useModelView((st) => st.shading)
  const backdrop = useModelView((st) => st.backdrop)
  const cavity = useModelView((st) => st.cavity)
  const cavityType = useModelView((st) => st.cavityType)
  const size = useModelView((st) => st.size)
  const [cavityOpen, setCavityOpen] = useState(false)
  const cavityPop = usePopover(cavityOpen, () => setCavityOpen(false))
  if (!id || !s) return null
  const setCavity = (pct: number) => {
    const v = Math.max(0, Math.min(1, pct / 100))
    useModelView.setState({ cavity: v })
    viewer?.setCavity(v)
  }
  const setCavityType = (t: CavityType) => {
    useModelView.setState({ cavityType: t })
    viewer?.setCavityType(t)
  }
  const renderNow = (label: string, w: number, camera?: ModelCamera) => ({ label, png: viewer!.renderAt(w, w, camera) })
  return (
    <>
      <Box className="size-3.5 shrink-0 text-fg-faint" />
      <span className="shrink-0 truncate font-medium text-fg">{s.label || '3D model'}</span>
      <BarSep />
      <button className="btn-ghost btn-sm" disabled={!viewer} title="Back to the saved view (R)" onClick={() => viewer?.reset()}>
        <RotateCcw className="size-3" /> Reset
      </button>
      <Segmented
        className="w-48 shrink-0"
        value={shading}
        onChange={(v) => {
          useModelView.setState({ shading: v })
          viewer?.setShading(v)
        }}
        options={[
          { value: 'lit', label: 'Lit', title: "The model's own materials" },
          { value: 'shaded', label: 'Shaded', title: 'Plain grey under the lighting, to read the form' },
          { value: 'unlit', label: 'Unlit', title: 'Colours and textures only, no light' },
        ]}
      />
      <Segmented
        className="w-52 shrink-0"
        value={lighting}
        onChange={(v) => {
          useModelView.setState({ lighting: v })
          viewer?.setLighting(v)
        }}
        options={[
          { value: 'studio', label: 'Studio' },
          { value: 'soft', label: 'Soft' },
          { value: 'dramatic', label: 'Dramatic' },
        ]}
      />
      <Segmented
        className="w-48 shrink-0"
        value={backdrop}
        onChange={(v) => {
          useModelView.setState({ backdrop: v })
          viewer?.setBackdrop(v)
        }}
        options={[
          { value: 'transparent', label: 'None', title: 'Transparent background' },
          { value: 'grey', label: 'Grey' },
          { value: 'dark', label: 'Dark' },
        ]}
      />
      <div ref={cavityPop} className="relative shrink-0">
        <button
          className={`bar-btn h-6 ${cavity > 0 ? 'bar-btn-on' : ''}`}
          disabled={!viewer}
          title="Screen-space cavity darkening and edge highlight (like Blender)"
          onClick={() => setCavityOpen((o) => !o)}
        >
          <Sparkles className="size-3" /> Cavity {Math.round(cavity * 100)}%
        </button>
        {cavityOpen && (
          <div className="popover left-0 top-full mt-2 flex w-60 flex-col gap-2">
            <Segmented
              value={cavityType}
              onChange={setCavityType}
              options={[
                { value: 'screen', label: 'Screen', title: 'Screen-space edge highlight & creases' },
                { value: 'world', label: 'World', title: 'World-space 3D hemisphere cavity' },
                { value: 'both', label: 'Both', title: 'World-space cavity + screen-space edge highlight' },
              ]}
            />
            <SliderField
              label="Intensity"
              value={Math.round(cavity * 100)}
              min={0}
              max={100}
              format={(v) => `${v}%`}
              title="Cavity darkening and edge highlight intensity"
              onChange={setCavity}
            />
          </div>
        )}
      </div>
      <BarSep />
      <Segmented className="w-24 shrink-0" value={String(size)} onChange={(v) => useModelView.setState({ size: Number(v) })} options={[1024, 2048].map((n) => ({ value: String(n), label: `${n / 1024}K`, title: `${n} × ${n} px` }))} />
      <button className="btn-ghost btn-sm" disabled={!viewer} title="A new image card from this view" onClick={() => attempt(() => api.renderModel(id, [renderNow('render', size)]), 'Rendering')}>
        <Camera className="size-3" /> Render
      </button>
      <button
        className="btn-ghost btn-sm"
        disabled={!viewer}
        title="Front, left, back and right as image cards (from this view's distance and height)"
        onClick={() =>
          attempt(async () => {
            const t = await three()
            return api.renderModel(id, t.sideCameras(viewer!.cameraNow()).map((x) => renderNow(x.side, 1024, x.camera)))
          }, 'Rendering the views')
        }
      >
        Render views
      </button>
      <button
        className="btn-ghost btn-sm"
        disabled={!viewer}
        title="Make this view the board picture (a new version)"
        onClick={() => attempt(() => api.setModelPoster(id, viewer!.renderAt(1024, 1024), viewer!.cameraNow(), { look: lookNow(viewer!) }), 'Setting the poster')}
      >
        <ImageIcon className="size-3" /> Set poster
      </button>
      <button className="btn-primary btn-sm ml-auto" onClick={closeView}>
        Done
      </button>
    </>
  )
}

function ModelInspector() {
  const id = useModelView((s) => s.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  const viewer = useModelView((st) => st.viewer)
  const cavity = useModelView((st) => st.cavity)
  const cavityType = useModelView((st) => st.cavityType)
  if (!s) return null
  return (
    <>
      <PanelHeader icon={Box} iconClass="text-fg-muted">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-body font-medium text-fg">{s.label || '3D model'}</div>
          <div className="text-caption text-fg-faint">3D view · drag to orbit, right-drag to pan, wheel to zoom</div>
        </div>
      </PanelHeader>
      <ModelFacts s={s} />
      <Section id="model.shading" title="Cavity">
        <div className="flex flex-col gap-2">
          <Segmented
            value={cavityType}
            onChange={(t) => {
              useModelView.setState({ cavityType: t })
              viewer?.setCavityType(t)
            }}
            options={[
              { value: 'screen', label: 'Screen', title: 'Screen-space edge highlight & creases' },
              { value: 'world', label: 'World', title: 'World-space 3D hemisphere cavity' },
              { value: 'both', label: 'Both', title: 'World-space cavity + screen-space edge highlight' },
            ]}
          />
          <SliderField
            label="Intensity"
            value={Math.round(cavity * 100)}
            min={0}
            max={100}
            format={(v) => `${v}%`}
            title="Cavity darkening and edge highlight intensity (like Blender Workbench)"
            onChange={(pct) => {
              const v = Math.max(0, Math.min(1, pct / 100))
              useModelView.setState({ cavity: v })
              viewer?.setCavity(v)
            }}
          />
        </div>
      </Section>
    </>
  )
}

/** What the file holds. */
function ModelFacts({ s }: { s: BoardStack }) {
  const m = metaOf(s)
  if (!m) return null
  const [x, y, z] = m.size
  return (
    <section className="flex flex-col gap-1 border-b border-line bg-raised px-3 py-2 text-callout text-fg-muted">
      <div className="flex items-center gap-2">
        <Box className="size-3.5 shrink-0 text-fg-faint" />
        <span>
          {m.posterFromSource ? 'Rendering its poster…' : `${m.polycount.toLocaleString()} triangles · ${m.meshes} mesh${m.meshes === 1 ? '' : 'es'} · ${m.materials} material${m.materials === 1 ? '' : 's'}`}
        </span>
      </div>
      {!m.posterFromSource && (
        <div className="text-fg-faint">
          Size {x} × {y} × {z} (file units, usually metres)
        </div>
      )}
    </section>
  )
}

/** Nothing on the card itself, except that a generated model's real poster is rendered when it is first on screen. */
function ModelControls({ s }: { s: BoardStack; box: OverlayBox; selected: boolean }) {
  const pending = !!metaOf(s)?.posterFromSource
  useEffect(() => {
    if (pending) void autoPoster(s).catch((e) => studio.set({ error: `Could not render the model's poster: ${(e as Error).message}` }))
  }, [pending, s])
  return null
}

function modelActions(s: BoardStack): KindActions {
  if (!metaOf(s)) return {}
  const busy = s.busy
  const tools: CardAction[] = [
    { label: 'Render', icon: Camera, hint: 'A new image card from the saved view', disabled: busy, sub: [1024, 2048].map((n) => ({ label: `${n} × ${n}`, run: () => void render(s, n) })), order: 30 },
    { label: 'Render views', hint: 'Front, left, back and right as image cards', disabled: busy, run: () => void renderViews(s), order: 31 },
  ]
  return { tools }
}

export const modelView: KindView = {
  icon: Box,
  iconClass: 'text-fg-muted',
  look: { fill: null, stroke: CANVAS.cardEdge },
  labelRow: true,
  controls: ModelControls,
  open: modelOpen,
  actions: modelActions,
  inspector: [ModelFacts],
}
