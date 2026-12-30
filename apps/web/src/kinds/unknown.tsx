/** A card of a kind this Artex does not know (made by a newer one): kept as it is, shown as a plain frame with its kind. */
import { FileQuestion } from 'lucide-react'
import type { KindView } from './types'

import { CANVAS, FONT } from '../lib/palette'

export const unknownView: KindView = {
  icon: FileQuestion,
  look: { fill: CANVAS.card, stroke: CANVAS.cardEdge, block: () => CANVAS.cardRaised },
  labelRow: true,
  draw(card, ctx, d) {
    if (d.cssW < 80) return
    ctx.font = `11px ${FONT}`
    ctx.fillStyle = CANVAS.fgMuted
    ctx.fillText(card.fit(ctx, `A ${card.stack.kind} card (newer Artex)`, d.w - 20, 'k'), 10, 20)
  },
}
