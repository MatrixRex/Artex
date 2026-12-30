/** Empty card (docs/card-system.md §3.1): a pixel size and nothing yet. Made with the Card tool (C) or New card in the
 *  board menu; it becomes whatever is put into it, in place: Paint (an image card with a transparent picture of its
 *  size), Draw vector (a vector card with an artboard of its size), a dropped or imported file, or Generate with it
 *  selected (one result per empty card, at the aspect nearest its size). Double-click opens a picker of those. */
import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import { Brush, FileUp, PenTool, Sparkles, SquareDashed } from 'lucide-react'
import { api } from '../lib/api'
import type { BoardStack } from '../lib/types'
import { CommitInput } from '../components/common'
import { NumberField, PanelHeader } from '../components/ui'
import { attempt, studio, useStudio } from '../studio/store'
import { focusPrompt } from '../studio/prompt'
import { dropImageFiles } from '../studio/dropImages'
import { mountedLeafer } from '../leafer/LeaferCanvas'
import type { CardAction } from '../studio/CardActions'
import { importVideoFiles } from './video'
import { importModelFiles, isModelFile, MODEL_ACCEPT } from './model'
import { isVideoFile } from './videoFrames'
import type { KindActions, KindView, OpenView } from './types'
import { CANVAS, FONT } from '../lib/palette'

/** Sizes offered for a new or resized empty card. */
export const EMPTY_SIZES: { label: string; w: number; h: number }[] = [
  { label: 'Square 1:1', w: 1024, h: 1024 },
  { label: 'Landscape 4:3', w: 1024, h: 768 },
  { label: 'Portrait 3:4', w: 768, h: 1024 },
  { label: 'Wide 16:9', w: 1344, h: 768 },
  { label: 'Tall 9:16', w: 768, h: 1344 },
]

const pxOf = (s: BoardStack) => s.size ?? { w: 1024, h: 1024 }

/** Resolves once the card's stack passes `ok` (or after 10 s). */
function whenCard(id: string, ok: (s: BoardStack) => boolean) {
  return new Promise<BoardStack | null>((resolve) => {
    const check = () => {
      const s = studio.get().stacks[id]
      return s && ok(s) ? s : null
    }
    const now = check()
    if (now) return resolve(now)
    const timer = setTimeout(() => finish(null), 10000)
    const unsub = useStudio.subscribe(() => {
      const s = check()
      if (s) finish(s)
    })
    function finish(s: BoardStack | null) {
      clearTimeout(timer)
      unsub()
      resolve(s)
    }
  })
}

/** Paint into it: an image card with a transparent picture, open in Image edit on the brush. */
export async function fillPaint(id: string) {
  closePicker()
  const r = await attempt(() => api.paintBlank(id))
  if (!r) return
  const s = await whenCard(id, (st) => st.image?.id === r.image)
  if (s) mountedLeafer?.paint.enter(id, 'brush')
}

/** Draw into it: a vector card with an artboard of its size, open in Vector edit. */
export async function fillVector(id: string) {
  closePicker()
  const b = mountedLeafer
  const card = b?.sync.cards.get(id)
  if (b && card) await b.vector.fillEmpty(card)
}

/** A file into it: a picture becomes an image card, an SVG a vector card. */
export function fillImport(id: string) {
  closePicker()
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.accept = `image/png,image/jpeg,image/webp,image/gif,.svg,image/svg+xml,video/mp4,video/webm,${MODEL_ACCEPT}`
  input.onchange = () => {
    const picked = [...(input.files ?? [])]
    if (!picked.length) return
    const model = picked.find(isModelFile)
    if (model) {
      void fillFile(id, model, picked.filter((x) => x !== model))
      return
    }
    void fillFile(id, picked[0])
  }
  input.click()
}

const isSvg = (f: File) => f.type === 'image/svg+xml' || /\.svg$/i.test(f.name)

export async function fillFile(id: string, f: File, companions: File[] = []) {
  const b = mountedLeafer
  const card = b?.sync.cards.get(id)
  if (!b || !card) return
  if (isSvg(f)) return b.vector.fillEmpty(card, f)
  if (isVideoFile(f)) return importVideoFiles([f], { x: card.stack.x, y: card.stack.y }, id)
  if (isModelFile(f)) return importModelFiles([f], { x: card.stack.x, y: card.stack.y }, id, companions)
  const s = card.stack
  await dropImageFiles([f], { x: s.x + s.w / 2, y: s.y + s.h / 2 }, id)
}

/** Generate into it: the card selected, the prompt bar focused (Generate fills the selected empty cards). */
function fillGenerate(id: string) {
  closePicker()
  if (studio.get().selected.join() !== id) mountedLeafer?.app.editor.select(mountedLeafer.sync.cards.get(id)!)
  focusPrompt()
}

// -- the picker (its open view) ------------------------------------------------------------------------------------------

const usePicker = create<{ card: string | null }>(() => ({ card: null }))
const closePicker = () => usePicker.setState({ card: null })

const picker: OpenView = {
  id: 'empty',
  label: 'Fill…',
  hint: 'Paint, draw a vector, import a file or generate into it (double-click)',
  useCard: () => usePicker((s) => s.card),
  card: () => usePicker.getState().card,
  opens: () => true,
  enter: (_b, card) => usePicker.setState({ card: card.stack.id }),
  exit: closePicker,
  bar: PickerBar,
  overlay: PickerOverlay,
  onKey(_b, e) {
    if (e.key !== 'Escape') return false
    closePicker()
    return true
  },
  doubleTap: () => true,
}

function PickerBar() {
  const id = usePicker((s) => s.card)
  const name = useStudio((s) => (id ? s.stacks[id]?.label || 'Card' : ''))
  const px = useStudio((s) => (id && s.stacks[id] ? pxOf(s.stacks[id]) : null))
  return (
    <>
      <SquareDashed className="size-3.5 shrink-0 text-fg-faint" />
      <span className="shrink-0 text-fg-2">
        Fill <span className="font-medium text-fg">{name}</span>
        {px && <span className="text-fg-faint"> · {px.w} × {px.h}</span>}
      </span>
      <span className="truncate text-fg-faint">Pick what goes in · Esc or a click outside to cancel</span>
    </>
  )
}

/** The picker over the card: Paint, Draw vector, Import, Generate. A click outside closes it. */
function PickerOverlay() {
  const id = usePicker((s) => s.card)
  const card = id ? mountedLeafer?.sync.cards.get(id) : null
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!card || !box.current || !mountedLeafer) return
    const b = card.worldBoxBounds
    const view = mountedLeafer.app.view as HTMLElement
    const r = view.getBoundingClientRect()
    const host = box.current.offsetParent?.getBoundingClientRect() ?? r
    box.current.style.left = `${r.left - host.left + b.x + b.width / 2}px`
    box.current.style.top = `${r.top - host.top + b.y + b.height / 2}px`
  }, [card])
  if (!id) return null
  const items: [string, typeof Brush, () => void][] = [
    ['Paint', Brush, () => void fillPaint(id)],
    ['Draw vector', PenTool, () => void fillVector(id)],
    ['Import file…', FileUp, () => fillImport(id)],
    ['Generate…', Sparkles, () => fillGenerate(id)],
  ]
  return (
    <div className="absolute inset-0 z-(--z-ui-top)" onPointerDown={closePicker} data-empty-picker>
      <div ref={box} className="menu absolute w-40 -translate-x-1/2 -translate-y-1/2" onPointerDown={(e) => e.stopPropagation()}>
        {items.map(([label, Icon, run]) => (
          <button key={label} className="menu-item" onClick={run}>
            <Icon className="size-3.5" /> {label}
          </button>
        ))}
      </div>
    </div>
  )
}

// -- the kind ------------------------------------------------------------------------------------------------------------

export const emptyView: KindView = {
  icon: SquareDashed,
  iconClass: 'text-fg-muted',
  look: { fill: CANVAS.cardGhost, stroke: 'transparent', block: () => CANVAS.card },
  labelRow: true,
  draw(card, ctx, { w, h, r, cssW }) {
    const k = cssW / Math.max(1, w)
    ctx.save()
    ctx.setLineDash([6 / k, 4 / k])
    ctx.lineWidth = 1 / k
    ctx.strokeStyle = CANVAS.fgFaint
    ctx.beginPath()
    ctx.roundRect(0.5 / k, 0.5 / k, w - 1 / k, h - 1 / k, r)
    ctx.stroke()
    ctx.restore()
    if (cssW < 60) return
    const px = pxOf(card.stack)
    const big = Math.min(w, h) * k >= 90
    ctx.textAlign = 'center'
    ctx.font = `500 ${12 / k}px ${FONT}`
    ctx.fillStyle = CANVAS.fg2
    ctx.fillText(`${px.w} × ${px.h}`, w / 2, h / 2 + (big ? -2 / k : 4 / k))
    if (big) {
      ctx.font = `${10 / k}px ${FONT}`
      ctx.fillStyle = CANVAS.fgMuted
      ctx.fillText('Double-click to fill', w / 2, h / 2 + 14 / k)
    }
    ctx.textAlign = 'start'
  },
  open: picker,
  actions: emptyActions,
  panel: EmptyInspector,
}

function emptyActions(s: BoardStack): KindActions {
  const ai: CardAction[] = [
    { label: 'Generate into it…', icon: Sparkles, toolbar: true, hint: 'Describe it in the prompt bar: Generate fills the selected empty cards', run: () => fillGenerate(s.id), order: 30 },
  ]
  const tools: CardAction[] = [
    { label: 'Paint', icon: Brush, toolbar: true, hint: 'An image card with a transparent picture of this size', run: () => void fillPaint(s.id), order: 31 },
    { label: 'Draw vector', icon: PenTool, toolbar: true, hint: 'A vector card with an artboard of this size', run: () => void fillVector(s.id), order: 32 },
    { label: 'Import file…', run: () => fillImport(s.id), order: 33 },
    { label: 'Size', sub: EMPTY_SIZES.map((z) => ({ label: `${z.label} · ${z.w} × ${z.h}`, run: () => setPx(s.id, z) })), order: 34 },
  ]
  return { ai, tools }
}

const setPx = (id: string, size: { w: number; h: number }) => attempt(() => api.patchBoard({ stacks: [{ id, size: { w: size.w, h: size.h } }] }))

/** The Inspector of an empty card: its name, pixel size (with the sizes offered) and what can go in. */
function EmptyInspector({ s }: { s: BoardStack }) {
  const px = pxOf(s)
  return (
    <>
      <PanelHeader icon={SquareDashed} iconClass="text-fg-muted">
        <CommitInput className="min-w-0 flex-1 bg-transparent text-body font-medium text-fg outline-none" value={s.label} placeholder="Card" onCommit={(label) => attempt(() => api.patchBoard({ stacks: [{ id: s.id, label }] }))} />
      </PanelHeader>
      <div className="flex flex-col gap-3 p-3 text-callout">
        <div className="text-fg-faint">Empty card: whatever you put in gets this size.</div>
        <div className="flex items-center gap-2">
          <NumberField label="W" unit="px" width="sm" value={px.w} min={16} max={4096} onChange={(w) => setPx(s.id, { w: Math.round(w), h: px.h })} />
          <NumberField label="H" unit="px" width="sm" value={px.h} min={16} max={4096} onChange={(h) => setPx(s.id, { w: px.w, h: Math.round(h) })} />
        </div>
        <div className="flex flex-wrap gap-1">
          {EMPTY_SIZES.map((z) => (
            <button key={z.label} className={`chip ${z.w === px.w && z.h === px.h ? 'chip-on' : ''}`} onClick={() => setPx(s.id, z)}>
              {z.label}
            </button>
          ))}
        </div>
        <div className="mt-1 grid grid-cols-2 gap-2">
          <button className="btn justify-center" onClick={() => void fillPaint(s.id)}>
            <Brush className="size-3.5" /> Paint
          </button>
          <button className="btn justify-center" onClick={() => void fillVector(s.id)}>
            <PenTool className="size-3.5" /> Draw vector
          </button>
          <button className="btn justify-center" onClick={() => fillImport(s.id)}>
            <FileUp className="size-3.5" /> Import file…
          </button>
          <button className="btn justify-center" onClick={() => fillGenerate(s.id)}>
            <Sparkles className="size-3.5" /> Generate…
          </button>
        </div>
      </div>
    </>
  )
}
