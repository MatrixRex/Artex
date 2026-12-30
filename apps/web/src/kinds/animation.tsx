/** Animation card (docs/card-system.md §3.4): each version a sprite sheet with its grid (core animation.ts). On the board
 *  the card shows one frame and plays within the live-draw budget (leafer/live.ts): while selected or hovered, or with
 *  Play all on; its in-card controls are play / pause and frame n / N. Double-click opens Animation edit: the grid
 *  (columns, rows, frames, margins and gaps, Detect grid), fps, loop or ping-pong and a scrubber. AI edits work on the
 *  whole sheet (the grid stays); Make frames consistent (lines the frames up, no AI) and Edit one frame are its own.
 *  Grid changes and Make frames consistent are undo steps. Export › Animation: the sheet
 *  with a JSON of frame rects, a GIF, an animated WebP, the frames as PNGs. */
import { useState } from 'react'
import { create } from 'zustand'
import { Film, Pause, Play, ScanSearch, Sparkles, Wand2 } from 'lucide-react'
import { api, fileUrl } from '../lib/api'
import { frameAt, frameRect, gridOf, type AnimGrid, type BoardStack } from '../lib/types'
import { NumberField, PanelHeader, Segmented } from '../components/ui'
import { attempt, notify, studio, useStudio } from '../studio/store'
import { usePrompt } from '../studio/prompt'
import { BarSep } from '../studio/contextBar'
import { mountedLeafer } from '../leafer/LeaferCanvas'
import { cached, picture } from '../leafer/pictures'
import { togglePlay, useIsPlaying } from '../leafer/live'
import { useTools } from '../leafer/tools'
import type { CardAction } from '../studio/CardActions'
import type { KindActions, KindView, OpenView, OverlayBox } from './types'
import { CANVAS } from '../lib/palette'

const gridOfStack = (s: BoardStack) => gridOf(s.image?.media)

/** Frames shown by hand (the scrubber, a frame picked) while a card is not playing. */
export const useAnimFrame = create<Record<string, number>>(() => ({}))

const setFrame = (id: string, i: number) => {
  useAnimFrame.setState({ [id]: i })
  mountedLeafer?.sync.cards.get(id)?.forceRender()
}

/** A grid in full, margins and gaps included (setGrid merges, so a field left out would stay as it is). */
const fullGrid = (g: AnimGrid): AnimGrid => ({ ...g, mx: g.mx ?? 0, my: g.my ?? 0, gx: g.gx ?? 0, gy: g.gy ?? 0 })

/** An undo step for a grid change: back to the grid before, on the version it was made on. Changes to the same card
 *  less than a second apart (a field scrubbed, arrows held) are one step. */
class GridStep {
  time = Date.now()
  constructor(
    readonly card: string,
    readonly image: string,
    readonly before: AnimGrid,
    public after: AnimGrid,
  ) {}
  private put(g: AnimGrid) {
    if (studio.get().stacks[this.card]?.image?.id !== this.image) return
    void attempt(() => api.setGrid(this.card, fullGrid(g)))
  }
  undo() {
    this.put(this.before)
  }
  redo() {
    this.put(this.after)
  }
}

/** Change the grid of the version shown (the card resizes to the new cell), as an undo step. */
async function changeGrid(id: string, change: () => Promise<{ grid: AnimGrid }>) {
  const s = studio.get().stacks[id]
  const before = s && gridOfStack(s)
  const r = await attempt(change)
  const history = mountedLeafer?.sync.history
  if (!r || !before || !s.image || !history) return
  const last = history.lastCustom()
  if (last instanceof GridStep && last.card === id && last.image === s.image.id && Date.now() - last.time < 1000) {
    last.after = r.grid
    last.time = Date.now()
  } else history.pushCustom(new GridStep(id, s.image.id, before, r.grid))
}

const saveGrid = (id: string, grid: Partial<AnimGrid>) => changeGrid(id, () => api.setGrid(id, grid))
const detectGrid = (id: string) => changeGrid(id, () => api.detectGrid(id))

/** Make frames consistent: the frames lined up as a new version; undo shows the version before again. */
async function alignFrames(id: string) {
  const r = await attempt(() => api.alignFrames(id))
  if (!r) return
  if (!r.image) return notify('The frames already line up')
  const { image, prev } = r
  notify(`Frames lined up (moved up to ${Math.round(r.most)} px)`)
  mountedLeafer?.sync.history.pushCustom({
    undo: () => void attempt(() => api.setActive(id, prev)),
    redo: () => void attempt(() => api.setActive(id, image)),
  })
}

// -- Animation edit (the open view) --------------------------------------------------------------------------------------

const useAnimEdit = create<{ card: string | null }>(() => ({ card: null }))

const animEdit: OpenView = {
  id: 'animation',
  label: 'Edit',
  hint: 'The grid, fps, loop and a scrubber (double-click)',
  icon: Film,
  toolbar: true,
  useCard: () => useAnimEdit((s) => s.card),
  card: () => useAnimEdit.getState().card,
  opens: (_b, card) => !!gridOfStack(card.stack),
  enter: (b, card) => {
    useAnimEdit.setState({ card: card.stack.id })
    b.app.editor.select(card)
  },
  exit: () => useAnimEdit.setState({ card: null }),
  bar: AnimBar,
  inspector: AnimInspector,
  onKey(_b, e) {
    const id = useAnimEdit.getState().card
    const s = id ? studio.get().stacks[id] : null
    const g = s && gridOfStack(s)
    if (!id || !g) return false
    if (e.key === 'Escape') return useAnimEdit.setState({ card: null }), true
    if (e.key === ' ') return togglePlay(id, !isPlaying(id)), true
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      togglePlay(id, false)
      const cur = useAnimFrame.getState()[id] ?? 0
      setFrame(id, (cur + (e.key === 'ArrowRight' ? 1 : g.count - 1)) % g.count)
      return true
    }
    return false
  },
  doubleTap: () => true,
}

const isPlaying = (id: string) => !!mountedLeafer?.sync.cards.get(id)?.live

/** The context bar in Animation edit: play / pause, the scrubber, fps, loop and Done. */
function AnimBar() {
  const id = useAnimEdit((s) => s.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  const playing = useIsPlaying(id ?? '')
  const frame = useAnimFrame((f) => (id ? (f[id] ?? 0) : 0))
  const g = s && gridOfStack(s)
  if (!id || !s || !g) return null
  return (
    <>
      <Film className="size-3.5 shrink-0 text-fg-faint" />
      <span className="shrink-0 text-fg-2">
        Animation <span className="font-medium text-fg">{s.label || 'Animation'}</span>
      </span>
      <BarSep />
      <button className="btn-ghost btn-sm btn-icon" title={playing ? 'Pause (Space)' : 'Play (Space)'} onClick={() => togglePlay(id, !playing)}>
        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
      </button>
      <input
        type="range"
        className="w-40 shrink-0"
        min={0}
        max={g.count - 1}
        value={playing ? 0 : frame}
        title="Scrub through the frames (← →)"
        onChange={(e) => {
          togglePlay(id, false)
          setFrame(id, Number(e.target.value))
        }}
      />
      <span className="w-12 shrink-0 tabular-nums text-fg-muted">{playing ? '…' : `${frame + 1} / ${g.count}`}</span>
      <NumberField label="fps" width="sm" value={g.fps} min={1} max={60} onChange={(v) => saveGrid(id, { fps: Math.round(v) })} />
      <Segmented
        className="w-40 shrink-0"
        value={g.loop}
        onChange={(v) => saveGrid(id, { loop: v })}
        options={[
          { value: 'loop', label: 'Loop' },
          { value: 'pingpong', label: 'Ping-pong' },
        ]}
      />
      <button className="btn-primary btn-sm ml-auto" onClick={() => useAnimEdit.setState({ card: null })}>
        Done
      </button>
    </>
  )
}

/** The Inspector in Animation edit: the sheet with its grid drawn over it, the grid's numbers, Detect grid and the
 *  frames to pick. */
function AnimInspector() {
  const id = useAnimEdit((s) => s.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  if (!s?.image) return null
  return (
    <>
      <PanelHeader icon={Film} iconClass="text-fg-muted">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-body font-medium text-fg">{s.label || 'Animation'}</div>
          <div className="text-caption text-fg-faint">Animation edit · the grid is kept per version</div>
        </div>
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <GridEditor s={s} />
      </div>
    </>
  )
}

/** The sheet with its cells outlined (click one to show it), and the grid's numbers. */
function GridEditor({ s }: { s: BoardStack }) {
  const g = gridOfStack(s)
  const frame = useAnimFrame((f) => f[s.id] ?? 0)
  const img = s.image!
  if (!g) return null
  const pct = (v: number) => Math.round(v * 1000) / 10
  const set = (u: Partial<AnimGrid>) => saveGrid(s.id, u)
  return (
    <div className="flex flex-col gap-3 p-3 text-callout">
      <div className="checker relative w-full overflow-hidden rounded-field" style={{ aspectRatio: `${img.w} / ${img.h}` }}>
        <img src={fileUrl(img.file)} className="absolute inset-0 size-full" draggable={false} />
        {Array.from({ length: g.cols * g.rows }, (_, i) => {
          const r = frameRect(g, img.w, img.h, i)
          const used = i < g.count
          return (
            <button
              key={i}
              className={`absolute border ${i === frame ? 'border-sel bg-sel/15' : used ? 'border-ai/70 hover:bg-hover' : 'border-dashed border-fg-faint/40'}`}
              style={{ left: `${(r.x / img.w) * 100}%`, top: `${(r.y / img.h) * 100}%`, width: `${(r.w / img.w) * 100}%`, height: `${(r.h / img.h) * 100}%` }}
              title={used ? `Frame ${i + 1}` : 'Not used (past the frame count)'}
              disabled={!used}
              onClick={() => {
                togglePlay(s.id, false)
                setFrame(s.id, i)
              }}
            />
          )
        })}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <NumberField label="Cols" width="sm" value={g.cols} min={1} max={64} onChange={(v) => set({ cols: Math.round(v), count: Math.round(v) * g.rows })} />
        <NumberField label="Rows" width="sm" value={g.rows} min={1} max={64} onChange={(v) => set({ rows: Math.round(v), count: g.cols * Math.round(v) })} />
        <NumberField label="Frames" width="sm" value={g.count} min={1} max={g.cols * g.rows} onChange={(v) => set({ count: Math.round(v) })} />
        <NumberField label="fps" width="sm" value={g.fps} min={1} max={60} onChange={(v) => set({ fps: Math.round(v) })} />
        <NumberField label="Margin X" unit="%" width="sm" value={pct(g.mx ?? 0)} min={0} max={45} step={0.5} onChange={(v) => set({ mx: v / 100 })} />
        <NumberField label="Margin Y" unit="%" width="sm" value={pct(g.my ?? 0)} min={0} max={45} step={0.5} onChange={(v) => set({ my: v / 100 })} />
        <NumberField label="Gap X" unit="%" width="sm" value={pct(g.gx ?? 0)} min={0} max={45} step={0.5} onChange={(v) => set({ gx: v / 100 })} />
        <NumberField label="Gap Y" unit="%" width="sm" value={pct(g.gy ?? 0)} min={0} max={45} step={0.5} onChange={(v) => set({ gy: v / 100 })} />
      </div>
      <div className="flex items-center gap-2">
        <Segmented
          className="flex-1"
          value={g.loop}
          onChange={(v) => set({ loop: v })}
          options={[
            { value: 'loop', label: 'Loop' },
            { value: 'pingpong', label: 'Ping-pong' },
          ]}
        />
        <button className="btn btn-sm" title="Fit the grid to the sprites: how many cells, and margins and gaps that put each sprite in the middle of its cell" onClick={() => void detectGrid(s.id)}>
          <ScanSearch className="size-3.5" /> Detect grid
        </button>
      </div>
      <div className="text-fg-faint">
        {g.cols} × {g.rows} cells, {g.count} frame{g.count === 1 ? '' : 's'} at {g.fps} fps · sheet {img.w} × {img.h}
      </div>
    </div>
  )
}

// -- in-card controls -------------------------------------------------------------------------------------------------------

/** Play / pause and frame n / N at the card's bottom left, while selected or playing. */
function AnimControls({ s, box: p, selected }: { s: BoardStack; box: OverlayBox; selected: boolean }) {
  const playing = useIsPlaying(s.id)
  const frame = useAnimFrame((f) => f[s.id] ?? 0)
  const painting = useTools((t) => t.tool !== 'select')
  const g = gridOfStack(s)
  if (!g || g.count < 2 || (!selected && !playing) || painting) return null
  return (
    <div className="pointer-events-auto absolute flex items-center gap-1 rounded-btn bg-scrim/60 px-1 py-0.5 text-caption text-fg-2" style={{ left: p.x + 6, top: p.y + p.h - 26 }} onPointerDown={(e) => e.stopPropagation()}>
      <button className="grid size-5 place-items-center rounded-inner transition hover:bg-hover hover:text-fg active:bg-press" title={playing ? 'Pause' : 'Play'} onClick={() => togglePlay(s.id, !playing)}>
        {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
      </button>
      <span className="pr-1 tabular-nums">{playing ? `${g.count} frames` : `${frame + 1} / ${g.count}`}</span>
    </div>
  )
}

// -- actions ---------------------------------------------------------------------------------------------------------------

/** Edit one frame: which frame and what to change. */
export const useFrameDialog = create<{ card: string | null }>(() => ({ card: null }))

function animActions(s: BoardStack): KindActions {
  if (!s.image) return {}
  const busy = s.busy
  const ai: CardAction[] = [
    { label: 'Make frames consistent', icon: Wand2, disabled: busy, hint: 'Line the frames up so the subject stays in place while it plays (moves pixels, no AI)', run: () => alignFrames(s.id), order: 50 },
    { label: 'Edit one frame…', disabled: busy, hint: 'Pick a frame and say what to change; it is edited and put back', run: () => useFrameDialog.setState({ card: s.id }), order: 51 },
  ]
  const tools: CardAction[] = [
    { label: 'Detect grid', hint: 'Fit the grid to the sprites (cells, margins and gaps)', run: () => detectGrid(s.id) },
  ]
  return { ai, tools }
}

/** The dialog for Edit one frame (shown by the board while useFrameDialog.card is set). */
export function FrameEditDialog() {
  const id = useFrameDialog((d) => d.card)
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  const current = useAnimFrame((f) => (id ? (f[id] ?? 0) : 0))
  const [frame, setF] = useState<number | null>(null)
  const [text, setText] = useState('')
  const g = s && gridOfStack(s)
  if (!id || !s || !g) return null
  const i = frame ?? current
  const close = () => {
    useFrameDialog.setState({ card: null })
    setF(null)
    setText('')
  }
  const run = async () => {
    const d = usePrompt.getState().draft
    const ok = await attempt(() => api.animationEdit(id, { kind: 'frame', frame: i, text, quality: d.quality, model: d.model || undefined }))
    if (ok) close()
  }
  const r = frameRect(g, s.image!.w, s.image!.h, i)
  return (
    <div className="absolute inset-0 z-(--z-modal) grid place-items-center bg-scrim/50" onPointerDown={close}>
      <div className="material-sheet flex w-80 flex-col gap-3 p-4 text-callout" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="text-title3 font-semibold text-fg">Edit one frame</div>
        <div className="checker relative mx-auto overflow-hidden rounded-field" style={{ width: 120, height: (120 * r.h) / Math.max(1, r.w) }}>
          <img
            src={fileUrl(s.image!.file)}
            className="absolute max-w-none"
            style={{ width: (120 * s.image!.w) / r.w, left: (-120 * r.x) / r.w, top: (-120 * r.y) / r.w }}
            draggable={false}
          />
        </div>
        <NumberField label="Frame" width="sm" value={i + 1} min={1} max={g.count} onChange={(v) => setF(Math.round(v) - 1)} />
        <textarea className="field h-16 resize-none text-body" placeholder="What to change in this frame…" value={text} autoFocus onChange={(e) => setText(e.target.value)} />
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn-ai" disabled={!text.trim()} onClick={() => void run()}>
            <Sparkles className="size-3.5" /> Edit frame {i + 1}
          </button>
        </div>
      </div>
    </div>
  )
}

/** In the Details tab: the grid in short, and Animation edit. */
function GridSection({ s }: { s: BoardStack }) {
  const g = gridOfStack(s)
  if (!g) return null
  return (
    <section className="flex items-center gap-2 border-b border-line bg-raised px-3 py-2 text-callout text-fg-muted">
      <Film className="size-3.5 shrink-0 text-fg-faint" />
      <div className="min-w-0 flex-1">
        {g.cols} × {g.rows} grid · {g.count} frames · {g.fps} fps · {g.loop === 'pingpong' ? 'ping-pong' : 'loop'}
      </div>
      <button
        className="btn btn-sm shrink-0"
        onClick={() => {
          const b = mountedLeafer
          const card = b?.sync.cards.get(s.id)
          if (b && card) animEdit.enter(b, card)
        }}
      >
        Edit grid
      </button>
    </section>
  )
}

// -- the kind --------------------------------------------------------------------------------------------------------------

export const animationView: KindView = {
  icon: Film,
  iconClass: 'text-fg-muted',
  look: { fill: CANVAS.card, stroke: CANVAS.cardEdge },
  labelRow: true,
  draw(card, ctx, d) {
    const s = card.stack
    const img = s.image
    const g = img && gridOf(img.media)
    if (!img || !g) return card.drawPoster(ctx, d.tier, d.w, d.h)
    const i = card.live ? frameAt(g, card.live.now - card.live.since) : Math.min(g.count - 1, useAnimFrame.getState()[s.id] ?? 0)
    // A cell is a small part of the sheet: the full picture while playing or when the cell needs more than the thumbnail.
    const cell = frameRect(g, img.w, img.h, 0)
    const need = (d.cssW * devicePixelRatio * img.w) / Math.max(1, cell.w)
    const want = card.live || need > 512 ? 'full' : 'thumb'
    const ready = () => card.forceRender()
    const files = { thumb: img.thumb, full: img.file }
    const bmp = picture(files[want], want, img.id, ready) ?? cached(files.full) ?? cached(files.thumb)
    if (!bmp) {
      ctx.fillStyle = CANVAS.block
      ctx.fillRect(0, 0, d.w, d.h)
      return
    }
    // The bitmap may be the thumbnail: scale the cell rect to it.
    const k = bmp.width / img.w
    const r = frameRect(g, img.w, img.h, i)
    const fit = Math.min(d.w / r.w, d.h / r.h)
    const dw = r.w * fit
    const dh = r.h * fit
    ctx.drawImage(bmp, r.x * k, r.y * k, r.w * k, r.h * k, (d.w - dw) / 2, (d.h - dh) / 2, dw, dh)
  },
  live: { auto: true, plays: (s) => (gridOfStack(s)?.count ?? 1) > 1 },
  controls: AnimControls,
  open: animEdit,
  actions: animActions,
  inspector: [GridSection],
}
