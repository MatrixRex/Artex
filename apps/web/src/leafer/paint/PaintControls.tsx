/** Paint mode's controls (docs/ui-redesign.md §3.3), in the edit modes' layout (components/EditMode.tsx): the context
 *  bar's card menu (Export…) and Selection menu, then the paint tool on and its options (the tool's brush from the
 *  library, colours, size, hardness, opacity, flow, tolerance, and Brush Studio for the whole brush), and Done; the
 *  Inspector's active layer and paint actions (PaintLayersPanel.tsx); and the brush outline that follows the pointer
 *  over a card's picture. */
import { useEffect, useState } from 'react'
import { ArrowLeftRight, Crop, Paintbrush, SlidersHorizontal, SquareDashed } from 'lucide-react'
import type { App } from 'leafer-editor'
import { useTools } from '../tools'
import type { PaintController, PictureFormat } from './controller'
import { PNG_SCALES } from '../vector/exporter'
import { editBrush } from './brushLibrary'
import { DAB_TOOLS, setBrushSize, setColor, swapColors, useBrush, usePaint, type PaintTool } from './state'
import { PAINT_HINTS, PAINT_TOOLS } from './paintTools'
import { ColorPicker, Section } from '../../components/ui'
import { BarMenu, CardMenu, EditBar, EditHeader, type ExportSpec, type MenuItem } from '../../components/EditMode'
import { Box, Num } from '../../components/PropGrid'
import { PaintLayerProps } from './PaintLayersPanel'
import { cardTitle } from '../../studio/boardView'
import { useStudio } from '../../studio/store'
import { BrushButton } from './BrushPicker'
import { BrushStudioHost, openBrushStudio } from './BrushStudio'

const DAB = DAB_TOOLS as PaintTool[]

/** The card in Paint mode's name. */
function usePaintedName() {
  const card = usePaint((s) => s.card)
  return useStudio((s) => (card && s.stacks[card] ? cardTitle(s.stacks[card]) : ''))
}

/** The context bar in Image edit: the card and Selection menus, the tool on and only the options that apply to it, and
 *  Done. */
export function PaintBar({ paint }: { paint: PaintController }) {
  const name = usePaintedName()
  const stack = usePaint((s) => s.card)
  const selected = usePaint((s) => !!(s.card && s.cards[s.card]?.selection))
  const sub = usePaint((s) => s.tool)
  const hand = useTools((s) => s.tool === 'hand')
  const b = useBrush()
  const tolerance = usePaint((s) => s.tolerance)
  const tool = hand ? 'hand' : sub
  const def = PAINT_TOOLS.find((t) => t.id === tool)
  const dab = !hand && DAB.includes(sub)
  const sized = dab || (!hand && sub === 'mask')
  const percent = (label: string, v: number, set: (v: number) => void, title: string, min = 0) => (
    <Num fixed label={label} title={title} unit="%" value={Math.round(v * 100)} min={min} max={100} onChange={(x) => set(x / 100)} />
  )
  // Boxes by proximity: Size | Hardness, Opacity | Flow (Strength for smudge). Size and opacity are kept for the brush;
  // hardness and flow change the brush itself.
  const size = sized && <Num fixed label="Size" title="Brush size in the picture's pixels ([ and ]), kept for this brush" unit="px" value={b.size} min={1} max={1000} onChange={(v) => setBrushSize({ size: Math.round(v) })} />
  const hardness = sized && b.shape === 'round' && percent('Hardness', b.hardness, (v) => editBrush(b.id, { hardness: v }), 'Soft (0) to hard (100) edge')
  const opacity = !hand && sub !== 'smudge' && sub !== 'lasso' && sub !== 'mask' && sub !== 'crop' && percent('Opacity', b.opacity, (v) => setBrushSize({ opacity: v }), 'The most one stroke covers, kept for this brush', 1)
  const flow = dab && percent(sub === 'smudge' ? 'Strength' : 'Flow', b.flow, (v) => editBrush(b.id, { flow: v }), sub === 'smudge' ? 'How far the colours are dragged' : 'How much each dab adds: lower builds up like an airbrush', 1)
  const exporter: ExportSpec = {
    formats: FORMATS,
    format: 'png',
    scale: 1,
    scales: PNG_SCALES,
    title: 'The picture with its visible paint, as the card shows it: PNG, JPG or WebP',
    run: (f, k) => (stack ? paint.exportPicture(stack, f as PictureFormat, k) : Promise.resolve()),
  }
  const select: MenuItem[] = SELECTION_ACTIONS.map((a, i) => ({
    label: a.label,
    title: a.title,
    keys: a.id === 'clear' ? 'Esc' : undefined,
    sep: i === 1,
    disabled: !stack || (a.needs && !selected),
    onClick: () => stack && paint.selectionAction(stack, a.id),
  }))
  return (
    <EditBar
      menus={
        <>
          <CardMenu icon={Paintbrush} name={name} exporter={exporter} />
          <BarMenu label="Selection" icon={SquareDashed} title="Selection: fill, select all, invert, deselect" items={select} />
        </>
      }
      tool={def?.name}
      hint={PAINT_HINTS[tool]}
      done={{ title: 'Done editing: the paint layers are saved as you paint (Esc)', onClick: () => paint.leave() }}
    >
      {dab && <BrushButton />}
      {!hand && (sub === 'brush' || sub === 'fill') && <ColorPair />}
      {(size || hardness) && (
        <Box className="w-auto shrink-0">
          {size}
          {hardness}
        </Box>
      )}
      {(opacity || flow) && (
        <Box className="w-auto shrink-0">
          {opacity}
          {flow}
        </Box>
      )}
      {!hand && sub === 'fill' && (
        <Box className="w-auto shrink-0">{percent('Tolerance', tolerance, (v) => usePaint.setState({ tolerance: v }), 'How far a colour may be from the clicked one and still fill')}</Box>
      )}
      {dab && (
        <button className="btn-outline btn-sm shrink-0" title="Brush Studio: the whole brush (stroke, taper, shape, grain, dynamics, pen) with a pad to try it" onClick={() => openBrushStudio(b.id)}>
          <SlidersHorizontal className="size-3" /> Brush Studio
        </button>
      )}
      <BrushStudioHost />
    </EditBar>
  )
}

const SELECTION_ACTIONS = [
  { id: 'fill', label: 'Fill with brush colour', title: 'Paint the whole selection with the brush colour at its opacity, on the active layer', needs: true },
  { id: 'all', label: 'Select all', title: 'Select the whole picture as the card shows it (its crop)', needs: false },
  { id: 'invert', label: 'Invert', title: 'Select what is not selected and drop what is (soft edges flip too)', needs: false },
  { id: 'clear', label: 'Deselect', title: 'Drop the selection: tools work on the whole picture again (Esc)', needs: true },
] as const

const FORMATS = [
  { v: 'png', label: 'PNG', scaled: true },
  { v: 'jpg', label: 'JPG', scaled: true },
  { v: 'webp', label: 'WebP', scaled: true },
]

/** The brush colour and the second colour, with the swap between them (X), in one box. */
function ColorPair() {
  const color = usePaint((s) => s.color)
  const secondary = usePaint((s) => s.secondary)
  return (
    <Box className="w-auto shrink-0 items-center gap-1 divide-x-0 px-0.5">
      <ColorPicker inset value={color} alpha={false} title="Brush colour" onChange={setColor} />
      <button className="grid size-4 place-items-center text-fg-faint transition hover:text-fg" title="Swap the colours (X)" aria-label="Swap the colours" onClick={swapColors}>
        <ArrowLeftRight className="size-3" />
      </button>
      <ColorPicker inset value={secondary} alpha={false} title="Second colour (X swaps it in)" onChange={(c) => usePaint.setState({ secondary: c })} />
    </Box>
  )
}

/** The Inspector in Image edit: the active layer's opacity and blend, and the paint actions (Apply, Render with AI);
 *  on Crop, what cropping does first. */
export function PaintInspector() {
  const name = usePaintedName()
  const id = usePaint((s) => s.card)
  const crop = usePaint((s) => s.tool === 'crop')
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  return (
    <>
      <EditHeader icon={crop ? Crop : Paintbrush} name={name} mode={crop ? 'Image edit · Crop' : 'Image edit'} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {crop && (
          <Section id="paint.crop" title="Crop">
            <p className="text-callout text-fg-faint">
              Drag the box or its handles on the card. Each version keeps its own crop, and nothing is lost: the picture and its paint layers stay whole, so the crop can be moved or widened again later, and Ctrl+Z takes it back; a box not drawn yet changes its box on the source. Done (on the card) or Enter applies it, Esc cancels; another tool or leaving Image edit applies it too.
            </p>
          </Section>
        )}
        {s?.image && <PaintLayerProps s={s} />}
      </div>
    </>
  )
}

/** The brush's size on screen, around the pointer, over a paintable picture, while the paint tool is on. */
export function PaintCursor({ app, paint }: { app: App; paint: PaintController }) {
  const on = useTools((s) => s.tool === 'paint')
  return on ? <BrushCursor app={app} paint={paint} /> : null
}

function BrushCursor({ app, paint }: { app: App; paint: PaintController }) {
  const size = useBrush().size
  const tool = usePaint((s) => s.tool)
  const cloning = tool === 'clone' || tool === 'heal'
  /** The pointer, the brush's size on screen and (clone, healing) where it copies from, in the view's pixels. */
  const [at, setAt] = useState<{ x: number; y: number; d: number; src: { x: number; y: number } | null } | null>(null)
  useEffect(() => {
    const host = app.view as HTMLElement
    const move = (e: globalThis.PointerEvent) => {
      const page = app.getPagePointByClient(e)
      const card = paint.cardAt(page)
      const img = card?.stack.image
      if (!card || !img) return setAt(null)
      const r = host.getBoundingClientRect()
      // One image pixel on screen: the card's picture scale times the zoom.
      const ih = card.height ?? 0
      const k = Math.min((card.width ?? 0) / img.w, ih / img.h) * Math.abs(card.worldTransform.scaleX)
      const src = cloning ? paint.cloneSource(card.stack.id, app.getWorldPointByClient(e)) : null
      setAt({ x: e.clientX - r.left, y: e.clientY - r.top, d: size * k, src })
    }
    const out = () => setAt(null)
    host.addEventListener('pointermove', move)
    // After Alt+click (the source is set on the press) and after a stroke (it sets the offset).
    host.addEventListener('pointerup', move)
    host.addEventListener('pointerleave', out)
    return () => {
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerup', move)
      host.removeEventListener('pointerleave', out)
    }
  }, [app, paint, size, cloning])
  if (!at || tool === 'lasso' || tool === 'fill') return null
  const d = Math.max(2, at.d)
  return (
    <>
      <div
        className="pointer-events-none absolute z-(--z-cursor) rounded-full border border-fg/80 mix-blend-difference"
        style={{ left: at.x - d / 2, top: at.y - d / 2, width: d, height: d }}
      />
      {at.src && (
        // The clone source: a dashed ring of the brush's size with a crosshair at its centre.
        <div className="pointer-events-none absolute z-(--z-cursor) mix-blend-difference" style={{ left: at.src.x - d / 2, top: at.src.y - d / 2, width: d, height: d }}>
          <div className="absolute inset-0 rounded-full border border-dashed border-fg/80" />
          <div className="absolute left-1/2 top-1/2 h-4 w-px -translate-x-1/2 -translate-y-1/2 bg-fg/80" />
          <div className="absolute left-1/2 top-1/2 h-px w-4 -translate-x-1/2 -translate-y-1/2 bg-fg/80" />
        </div>
      )}
    </>
  )
}
