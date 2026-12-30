/** Composite: cards layered on top of each other on the board become one new picture (server composite.ts). The bottom
 *  card is the base, the others sit on it where they are; the AI lights them by the base's light and casts their
 *  shadows into it. The board knows the stacking order and where each picture is, so the request carries both. */
import type { IUI } from 'leafer-editor'
import { api } from '../lib/api'
import { mountedLeafer } from '../leafer/LeaferCanvas'
import { CardElement } from '../leafer/card'
import type { BoardStack } from '../lib/types'
import { attempt, studio } from './store'
import { expandPresetText, usePrompt } from './prompt'

/** Cards whose picture is drawn as a whole on the board (an animation shows one cell, a slide card a page). */
export const layerable = (s: BoardStack) => !!s.image && !s.busy && (s.kind === 'image' || s.kind === 'vector' || s.kind === 'model')

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Where a card's picture is on the board: contained and centred in the card, as it is drawn. */
function pictureRect(card: CardElement): Rect {
  const r = card.getBounds('box', 'page')
  const img = card.stack.image!
  const k = Math.min(r.width / img.w, r.height / img.h)
  const w = img.w * k
  const h = img.h * k
  return { x: r.x + (r.width - w) / 2, y: r.y + (r.height - h) / 2, w, h }
}

/** The cards' stacking order, the one drawn first at the bottom (frames hold cards; the order is the board's). */
function stacking(root: IUI) {
  const order = new Map<string, number>()
  const walk = (u: IUI) => {
    if (u instanceof CardElement) return void order.set(u.stack.id, order.size)
    for (const c of (u as unknown as { children?: IUI[] }).children ?? []) walk(c)
  }
  walk(root)
  return order
}

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** Composite the cards: the lowest on the board is the base. `text`: the artist's notes (where the sun is…). */
export async function compositeCards(stacks: BoardStack[], text: string, o: { quality?: string; model?: string } = {}) {
  const board = mountedLeafer
  if (!board) throw new Error('Open the board first')
  const cards = stacks.filter(layerable)
  if (cards.length < 2) throw new Error('Select at least two cards with a picture, layered on top of each other')
  const z = stacking(board.app.tree as unknown as IUI)
  const ordered = cards
    .map((s) => ({ s, card: board.sync.cards.get(s.id), z: z.get(s.id) ?? 0 }))
    .filter((x): x is { s: BoardStack; card: CardElement; z: number } => !!x.card)
    .sort((a, b) => a.z - b.z)
  const layers = ordered.map(({ s, card }) => ({ stack: s.id, rect: pictureRect(card) }))
  const base = layers[0].rect
  for (const [i, l] of layers.entries()) {
    if (i && !overlap(base, l.rect)) throw new Error(`${ordered[i].s.label || ordered[i].s.id} is not on top of the bottom card (${ordered[0].s.label || ordered[0].s.id}): move it over it`)
  }
  return api.composite({ layers, text, ...o })
}

/** The words in the bar as plain text for the AI (presets spelled out, pasted cards dropped). */
const notes = (t: string) => expandPresetText(t).replace(/\{\{ref:[\w-]+\}\}/g, '').trim()

/** The selected cards, composited, with the bar's text as notes and its quality and model (the /composite command). */
export function compositeSelected() {
  const st = studio.get()
  const d = usePrompt.getState().draft
  const stacks = st.selected.map((id) => st.stacks[id]).filter(Boolean)
  return attempt(() => compositeCards(stacks, notes(d.text), { quality: d.quality, model: d.model || undefined }), 'Compositing')
}
