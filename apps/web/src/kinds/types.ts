/** How a card kind looks and acts in the web app (docs/card-system.md §2.3); what it can do is its KindSpec in core.
 *  One view per kind in this folder; kindView (index.ts) gives the one for a card. */
import type { ComponentType, FC } from 'react'
import type { BoardStack, HistoryImage } from '../lib/types'
import type { CardAction } from '../studio/CardActions'
import type { CardElement } from '../leafer/card'
import type { Tier } from '../leafer/pictures'
import type { BoardCtx } from '../leafer/boardCtx'

/** A tool in an open view's strip (the board's ToolDef, or a view's own: slot groups them, keys pick them). */
export interface StripTool {
  id: string
  icon: ComponentType<{ className?: string }>
  name: string
  keys?: string
  hint?: string
  slot: string
  /** The strip's section (a divider and a small heading before it). */
  group?: string
}

/** What double-click opens on a card (docs/card-system.md §2.3): a mode with its own tool strip, context bar, Inspector
 *  and Layers panels while it is open. One open view at a time (leafer/openViews.ts). */
export interface OpenView {
  id: string
  /** Its entry in the card's menu ("Edit"), and the toolbar's when `toolbar`. */
  label: string
  hint?: string
  icon?: ComponentType<{ className?: string }>
  toolbar?: boolean
  /** The card open in it now, from the view's own store (a hook), or null. */
  useCard(): string | null
  card(): string | null
  /** Can this card be opened in it now. */
  opens(b: BoardCtx, card: CardElement): boolean
  enter(b: BoardCtx, card: CardElement): void
  exit(b: BoardCtx): void
  /** The tool strip while open. */
  strip?: {
    /** Remembers each slot's last tool under this name. */
    id: string
    /** Every tool (their keys pick them while open). */
    tools: StripTool[]
    /** The slots to show now (a hook). */
    useSlots(): { id: string; tools: StripTool[] }[]
    /** The tool on (a hook). */
    useTool(): string
    pick(b: BoardCtx, id: string): void
  }
  /** The context bar while open. */
  bar?: FC<{ b: BoardCtx }>
  /** The whole Inspector while open. */
  inspector?: FC
  /** The left sidebar's Layers tab while open. shown: the sidebar is showing. */
  layers?: FC<{ shown: boolean }>
  /** DOM over the board while open (crop handles…). */
  overlay?: FC<{ b: BoardCtx }>
  /** The prompt bar stays while open: the card stays selected and the bar's edit goes to it (Slides view). */
  promptBar?: boolean
  /** Keys while open, before the board's; true when used (Esc closing a picker). */
  onKey?(b: BoardCtx, e: KeyboardEvent): boolean
  /** A double-click while open; true when used (otherwise the card under it opens as usual). */
  doubleTap?(b: BoardCtx, e: import('leafer-editor').PointerEvent): boolean
}

/** Drawn every frame while it plays (an animation, a video), within the live-draw budget (leafer/live.ts). */
export interface LiveDraw {
  /** Plays on its own when selected, hovered or with Play all on (an animation); otherwise only after its Play button (a video). */
  auto: boolean
  /** Has something to play (e.g. more than one frame). */
  plays?(s: BoardStack): boolean
}

/** What the card element knows when it draws: its size (card units), corner radius, picture tier and screen width. */
export interface DrawInfo {
  w: number
  h: number
  r: number
  tier: Tier
  /** Width on screen in CSS px. */
  cssW: number
  /** Big enough for the React overlay (card.ts OVERLAY_MIN). */
  overlaid: boolean
}

/** Where a card is on screen, for its overlay. k: screen px per card unit. */
export interface OverlayBox {
  x: number
  y: number
  w: number
  h: number
  k: number
}

/** A kind's own action entries for one card: AI actions and the picture tools group. `order` places each among the
 *  shared ones (Apply marks 10, Extract 20, Variations 40; default 100). */
export interface KindActions {
  ai?: CardAction[]
  tools?: CardAction[]
}

export interface KindView {
  icon: ComponentType<{ className?: string; 'aria-label'?: string }>
  /** Colour of the icon where it stands alone (Layers, the Inspector header). */
  iconClass?: string
  /** The card's frame on the board: fill, outline, and its colour as one block far out (default: the picture's). */
  /** `fill` null leaves the body see-through (the picture alone, with its outline). */
  look: { fill: string | null; stroke: string; block?: (s: BoardStack) => string }
  /** Has the label row above it (name, badges, version stepper). */
  labelRow: boolean
  /** Draws the content. For a kind with a poster it is drawn clipped to the card, under the busy dim and error strip;
   *  default: the poster. A kind without one draws everything itself. */
  draw?(card: CardElement, ctx: CanvasRenderingContext2D, d: DrawInfo): void
  /** Replaces the overlay (label row, Busy) for a card big enough on screen. */
  overlay?: FC<{ s: BoardStack; box: OverlayBox; selected: boolean }>
  /** Its own entries in the action list (cardActions) for one card. */
  actions?(s: BoardStack): KindActions
  /** Its sections at the top of the Inspector's Details tab. */
  inspector?: FC<{ s: BoardStack; history: HistoryImage[] }>[]
  /** Replaces the whole Inspector when it is the one card selected. */
  panel?: FC<{ s: BoardStack }>
  /** In-card DOM controls (play / pause, frame n / N) over a card big enough on screen. */
  controls?: FC<{ s: BoardStack; box: OverlayBox; selected: boolean }>
  /** What double-click opens. */
  open?: OpenView
  /** Drawn every frame while playing. */
  live?: LiveDraw
}
