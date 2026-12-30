/** Vector card: each version a vector document, its poster rendered from it. Edited as paths (vector/session.ts). */
import { Brush, Spline } from 'lucide-react'
import type { BoardStack } from '../lib/types'
import { openEditor } from '../studio/CardActions'
import type { KindActions, KindView } from './types'
import { vectorEdit } from './vectorEdit'
import { CANVAS } from '../lib/palette'

export const vectorView: KindView = {
  icon: Spline,
  iconClass: 'text-fg-muted',
  // Its picture is transparent: a faint fill and its outline mark the artboard, the board shows through.
  look: { fill: CANVAS.cardGhost, stroke: CANVAS.cardEdge },
  labelRow: true,
  actions: vectorActions,
  open: vectorEdit,
  draw(card, ctx, d) {
    // Open for editing: the live document is drawn (a child of the clip), not the poster.
    if (!card.docOpen) return card.drawPoster(ctx, d.tier, d.w, d.h)
    ctx.fillStyle = CANVAS.cardGhost
    ctx.fillRect(0, 0, d.w, d.h)
  },
}

/** A text edit (typed in the prompt bar) redraws the drawing; Masked edit changes only the painted part's shapes (the rest of the SVG is kept as it is). */
function vectorActions(s: BoardStack): KindActions {
  if (!s.image) return {}
  return {
    ai: [
      { label: 'Masked edit…', icon: Brush, toolbar: true, disabled: s.busy, hint: 'Paint over a part and say what it becomes: only the shapes there change', run: () => openEditor(s.id, 'brush'), order: 50 },
    ],
  }
}
