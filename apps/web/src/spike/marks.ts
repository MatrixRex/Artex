// Leafer spike: marks (pen strokes, arrows, text) drawn on a card. They live in the card's marks group, so they move,
// scale and clip with the card, and each image version keeps its own layer (saved as Leafer JSON).
import { Arrow, Pen, Text, type IPointData, type IUI } from 'leafer-editor'
import { type Card, currentImageId } from './board'

const layers = new Map<string, object[]>()
const key = (card: Card) => `${card.stack.id}:${currentImageId(card)}`

export const MARK_COLOR = '#ff3b6b'

export interface Stroke {
  card: Card
  update(p: IPointData): void
  end(): void
}

/** Start a pen stroke or an arrow at `p` (card-local, marks-group coordinates). */
export function startMark(card: Card, kind: 'pen' | 'arrow', p: IPointData): Stroke {
  if (kind === 'pen') {
    const pen = new Pen({ editable: true })
    pen.setStyle({ stroke: MARK_COLOR, strokeWidth: 4, strokeCap: 'round', strokeJoin: 'round' })
    pen.moveTo(p.x, p.y)
    card.marks.add(pen)
    return {
      card,
      update: (q) => {
        pen.lineTo(q.x, q.y)
        pen.paint()
      },
      end: () => save(card),
    }
  }
  const arrow = new Arrow({ points: [p.x, p.y, p.x, p.y], stroke: MARK_COLOR, strokeWidth: 4, editable: true, endArrow: 'arrow' })
  card.marks.add(arrow)
  return {
    card,
    update: (q) => arrow.set({ points: [p.x, p.y, q.x, q.y] }),
    end: () => save(card),
  }
}

export function addTextMark(card: Card, p: IPointData, text: string) {
  card.marks.add(new Text({ x: p.x, y: p.y, text, fill: MARK_COLOR, fontSize: 22, fontWeight: 'bold', editable: true }))
  save(card)
}

/** Save the marks of the version shown (call after any change). */
export function save(card: Card) {
  layers.set(key(card), card.marks.children.map((c: IUI) => c.toJSON()))
}

/** Swap the marks layer when the card shows another version. */
export function swapIn(card: Card) {
  card.marks.clear()
  for (const json of layers.get(key(card)) ?? []) card.marks.add(json as never)
}

export function marksCount(card: Card) {
  return layers.get(key(card))?.length ?? 0
}

/** Perf harness: three marks on a card (a squiggle, an arrow and a note), as an artist would leave them. */
export function seedMarks(card: Card) {
  const { w, h } = { w: card.stack.w, h: card.stack.h - 30 }
  const pen = new Pen({ editable: true })
  pen.setStyle({ stroke: MARK_COLOR, strokeWidth: 4, strokeCap: 'round', strokeJoin: 'round' })
  pen.moveTo(w * 0.15, h * 0.5)
  for (let i = 1; i <= 60; i++) pen.lineTo(w * (0.15 + 0.7 * (i / 60)), h * (0.5 + 0.15 * Math.sin(i / 4)))
  card.marks.add([
    pen,
    new Arrow({ points: [w * 0.9, h * 0.1, w * 0.6, h * 0.35], stroke: MARK_COLOR, strokeWidth: 4, endArrow: 'arrow', editable: true }),
    new Text({ x: w * 0.1, y: h * 0.75, text: 'make this brighter', fill: MARK_COLOR, fontSize: 18, fontWeight: 'bold', editable: true }),
  ])
  save(card)
}
