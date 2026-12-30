/** Image edit, the image kind's open view (docs/card-system.md §3.2): crop / extend handles on the card and the paint
 *  tools in the strip, one mode. Double-click (or Paint, B) opens it on the last paint tool; Crop (C) is a tool of its
 *  own, whose Done goes back to that tool (a box not drawn yet only crops, so it opens on Crop). Its state is Paint
 *  mode's (usePaint.card, paint/controller.ts). */
import { useEffect, useState } from 'react'
import { Paintbrush } from 'lucide-react'
import { slotsOf, useTools } from '../leafer/tools'
import { afterRender } from '../leafer/afterRender'
import { useStudio } from '../studio/store'
import { usePaint } from '../leafer/paint/state'
import { PAINT_TOOLS, type PaintStripTool } from '../leafer/paint/paintTools'
import { PaintBar, PaintInspector } from '../leafer/paint/PaintControls'
import { PaintLayersSide } from '../leafer/paint/PaintLayersPanel'
import { CropEditor, cropTarget } from '../leafer/CropEditor'
import type { BoardCtx } from '../leafer/boardCtx'
import type { OpenView } from './types'

const ALL = slotsOf(PAINT_TOOLS)
const CROP_ONLY = ALL.filter((s) => s.id === 'Crop' || s.id === 'Hand')

export const imageEdit: OpenView = {
  id: 'image',
  label: 'Edit',
  hint: 'Image edit: the paint tools and Crop (double-click, or B to paint)',
  icon: Paintbrush,
  toolbar: true,
  useCard: () => usePaint((s) => s.card),
  card: () => usePaint.getState().card,
  opens: (b, card) => b.paint.editable(card.stack.id),
  enter: (b, card) => b.paint.enter(card.stack.id),
  exit: (b) => b.paint.leave(),
  strip: {
    id: 'paint',
    tools: PAINT_TOOLS,
    useSlots() {
      // A box not drawn yet has no picture to paint: Crop alone.
      const id = usePaint((s) => s.card)
      const painted = useStudio((s) => !!(id && s.stacks[id]?.image))
      return painted ? ALL : CROP_ONLY
    },
    useTool() {
      const board = useTools((s) => s.tool)
      const sub = usePaint((s) => s.tool)
      return board === 'hand' ? 'hand' : sub
    },
    pick: (b, id) => b.paint.pick(id as PaintStripTool),
  },
  bar: ({ b }) => <PaintBar paint={b.paint} />,
  inspector: PaintInspector,
  layers: PaintLayersSide,
  overlay: ImageEditOverlay,
  doubleTap(_b, e) {
    // Painting: a double click is two dabs, not a way out; on another card it opens that one.
    const id = usePaint.getState().card
    let t = e.target as { parent?: unknown; stack?: { id: string } } | null
    while (t && !t.stack) t = t.parent as typeof t
    return !t || t.stack?.id === id
  },
}

/** Over the board while open: the crop handles on Crop. */
function ImageEditOverlay({ b }: { b: BoardCtx }) {
  const id = usePaint((s) => s.card)
  const crop = usePaint((s) => s.tool === 'crop')
  const s = useStudio((st) => (id ? st.stacks[id] : undefined))
  return crop && s && cropTarget(s) ? <CropOver b={b} id={s.id} /> : null
}

/** The crop editor over the card where it is on screen: measured again after every board render, so zooming (Shift+2,
 *  the wheel, Ctrl+=) mid-edit moves and scales it with the card. Done or Enter applies the crop and Esc drops it (both
 *  back to the paint tool); another tool, or leaving Image edit, applies it too. */
function CropOver({ b, id }: { b: BoardCtx; id: string }) {
  const s = useStudio((st) => st.stacks[id])
  const card = b.sync.cards.get(id)
  const [cb, setCb] = useState<{ x: number; y: number; width: number } | null>(null)
  useEffect(() => {
    if (!card) return setCb(null)
    return afterRender(b.app, () => {
      const r = card.worldBoxBounds
      setCb((p) => (p && p.x === r.x && p.y === r.y && p.width === r.width ? p : { x: r.x, y: r.y, width: r.width }))
    })
  }, [card, b])
  if (!card || !s || !cb) return null
  return <CropEditor s={s} cardW={card.width ?? 0} cardH={card.height ?? 0} screen={{ x: cb.x, y: cb.y, k: cb.width / (card.width || 1) }} board={b.app.view} onDone={() => b.paint.endCrop()} history={b.sync.history} paint={b.paint.layers.cards.get(id)} />
}
