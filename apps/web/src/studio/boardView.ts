/** The canvas as the rest of the studio sees it. Panels, shortcuts and actions go through this instead of the canvas
 *  library (Leafer, apps/web/src/leafer/). */
import type { BoardStack } from '../lib/types'
import { studio, useStudio } from './store'

/** A card's name and the version on show ("Knight v3"): its label, else its id as the
 *  Inspector shows it ("gen_12 v2"); never the prompt. */
export function cardTitle(s: BoardStack) {
  const n = s.image ? s.versionIds.indexOf(s.image.id) + 1 : 0
  return `${s.label || s.id}${n > 0 ? ` v${n}` : ''}`
}

/** The marks on one card: its drawing layer and loose marks lying over it. */
export interface CardMarks {
  count: number
  /** Written notes among the marks (text, sticky notes), as extra instructions. */
  text: string
  /** The card's image with the marks painted on, as a PNG data URL. */
  flatten(): Promise<string>
  /** Make loose marks over the card part of its drawing layer. */
  pin(): void
}

export interface BoardView {
  /** Select cards and fly to them. */
  focus(ids: string[], opts?: { zoom?: boolean }): void
  focusFrame(id: string): void
  /** F: the card open in an edit mode, else the selection, else everything. */
  zoomToSelectionOrFit(): void
  /** Dragging, resizing or drawing right now. */
  isInteracting(): boolean
  /** Typing in a shape on the canvas (text mark, label). */
  isEditingText(): boolean
  marksOn(s: BoardStack): CardMarks
  /** Remove the drawing layer of the image the card shows now. */
  clearMarks(stack: string): void
}

const NO_MARKS: CardMarks = { count: 0, text: '', flatten: async () => '', pin: () => {} }

/** The board view, when a canvas is mounted. */
export const boardView = () => studio.get().view

/** Select cards on the canvas and fly to them. */
export function focusStacks(ids: string[], opts: { zoom?: boolean } = {}) {
  boardView()?.focus(ids, opts)
}

export function marksOn(s: BoardStack): CardMarks {
  const v = boardView()
  return v && s.image ? v.marksOn(s) : NO_MARKS
}

/** Re-render when marks change on the canvas (the canvas bumps marksRev). */
export function useMarksOn(s: BoardStack) {
  useStudio((st) => st.marksRev)
  useStudio((st) => st.view)
  return marksOn(s)
}
