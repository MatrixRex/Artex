/** One open view at a time (docs/card-system.md §2.3): double-click asks the card's kind what it opens (KindView.open),
 *  and the tool strip, context bar, Inspector and Layers ask the open one for their content. Each view keeps whether it
 *  is open in its own store (Image edit: usePaint.card, Vector edit: useVector.open). */
import { OPEN_VIEWS, kindView, type OpenView } from '../kinds'
import type { BoardCtx } from './boardCtx'
import type { CardElement } from './card'
import { useTools } from './tools'

export interface Opened {
  view: OpenView
  card: string
}

/** The open view and its card now, or null. */
export function openView(): Opened | null {
  for (const view of OPEN_VIEWS) {
    const card = view.card()
    if (card) return { view, card }
  }
  return null
}

/** The open view, as a hook (re-renders when one opens or closes). */
export function useOpenView(): Opened | null {
  // OPEN_VIEWS is fixed, so the hooks are called in the same order every render.
  const cards = OPEN_VIEWS.map((v) => v.useCard())
  const i = cards.findIndex(Boolean)
  return i < 0 ? null : { view: OPEN_VIEWS[i], card: cards[i]! }
}

/** A card is being edited: one is open (Vector edit, Image edit) or the paint tool is on. The prompt bar and the
 *  Presets tab are hidden then: they act on the board selection, which changes under you there. A view that keeps the
 *  card selected and is changed by prompt (Slides view) keeps them (OpenView.promptBar). */
export function useEditingCard(): boolean {
  const open = useOpenView()
  const paintTool = useTools((s) => s.tool === 'paint')
  return (!!open && !open.view.promptBar) || paintTool
}

/** Open a card in its kind's view (closing another one first). False when its kind opens nothing or not now. */
export function openCard(b: BoardCtx, card: CardElement): boolean {
  const view = kindView(card.stack.kind).open
  if (!view || !view.opens(b, card)) return false
  const now = openView()
  if (now?.card === card.stack.id && now.view === view) return true
  if (now && now.view !== view) now.view.exit(b)
  view.enter(b, card)
  return true
}

/** Close the open view, if any. */
export function closeOpen(b: BoardCtx) {
  openView()?.view.exit(b)
}
