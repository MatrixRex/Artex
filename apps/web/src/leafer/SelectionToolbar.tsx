/** A small toolbar just above the selection (below it when there is no room above), with the 3–4 main actions for
 *  that kind of selection (docs/ui-redesign.md §3.5). ⋯ opens the right-click menu, so there is one list of actions
 *  (canvas/CardActions.tsx). It follows the camera like the card overlays, and hides while dragging or resizing, in
 *  Vector edit and Paint mode, while drawing, and when the selection is tiny on screen. */
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { EditorEvent, Frame, PointerEvent, type App } from 'leafer-editor'
import { ChevronDown, Layers, MoreHorizontal, PenTool } from 'lucide-react'
import clsx from 'clsx'
import type { BoardStack } from '../lib/types'
import { kindView } from '../kinds'
import { useStudio } from '../studio/store'
import { useMarksOn } from '../studio/boardView'
import { usePopover } from '../components/usePopover'
import { IconButton, Toggle } from '../components/ui'
import { cardActions, makeSheet } from '../studio/CardActions'
import { CardElement } from './card'
import { openMenuAt } from './ContextMenu'
import { useTools } from './tools'
import { useVector } from './vector/state'
import { openCard, useOpenView } from './openViews'
import { mountedLeafer } from './LeaferCanvas'
import type { LeaferSync } from './sync'
import type { Tools } from './tools'
import { LABEL_MIN, LABEL_ROW } from './overlay'
import { afterRender } from './afterRender'

/** Smaller than this on screen, the selection gets no toolbar. */
const MIN_W = 48
const MIN_H = 32
const GAP = 8

interface Spot {
  x: number
  y: number
  w: number
  h: number
  /** The view's size. */
  vw: number
  vh: number
}

export function SelectionToolbar({ app, sync, tools }: { app: App; sync: LeaferSync; tools: Tools }) {
  const [spot, setSpot] = useState<Spot | null>(null)
  const selected = useStudio((s) => s.selected)
  const stacks = useStudio((s) => s.stacks)
  // Not over an open card (Image edit, Vector edit) or while one saves, nor with the paint tool on.
  const open = useOpenView()
  const saving = useVector((s) => s.saving)
  const opened = !!open || saving
  const painting = useTools((s) => s.tool === 'paint')
  const bar = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLSpanElement>(null)
  const [size, setSize] = useState({ w: 0, h: 34 })

  useEffect(() => {
    let frame = 0
    const measure = () => {
      frame = 0
      const list = app.editor.list
      const e = app.editor
      if (!list.length || e.dragging || e.resizing || e.rotating || e.gesturing || tools.busy) return setSpot(null)
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (const u of list) {
        const b = u.worldBoxBounds
        x0 = Math.min(x0, b.x)
        y0 = Math.min(y0, b.y)
        x1 = Math.max(x1, b.x + b.width)
        y1 = Math.max(y1, b.y + b.height)
      }
      const view = app.tree.canvas.bounds
      const next = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, vw: view.width, vh: view.height }
      if (next.w < MIN_W || next.h < MIN_H || x1 < 0 || y1 < 0 || x0 > view.width || y0 > view.height) return setSpot(null)
      setSpot((p) => (p && Math.abs(p.x - next.x) < 0.5 && Math.abs(p.y - next.y) < 0.5 && Math.abs(p.w - next.w) < 0.5 && Math.abs(p.h - next.h) < 0.5 && p.vw === next.vw && p.vh === next.vh ? p : next))
    }
    const schedule = () => (frame ||= requestAnimationFrame(measure))
    const offRender = afterRender(app, measure)
    const upIds = app.on_(PointerEvent.UP, schedule)
    app.editor.on(EditorEvent.SELECT, schedule)
    return () => {
      offRender()
      app.off_(upIds)
      app.editor.off(EditorEvent.SELECT, schedule)
      cancelAnimationFrame(frame)
    }
  }, [app, tools])

  // The bar's own size, for placing it (measured after each render, before it is drawn).
  useLayoutEffect(() => {
    const el = bar.current
    if (el) setSize((p) => (p.w === el.offsetWidth && p.h === el.offsetHeight ? p : { w: el.offsetWidth, h: el.offsetHeight }))
  })

  if (!spot || opened || painting) return null
  const cards = selected.map((id) => stacks[id]).filter((s): s is BoardStack => !!s)
  // Only marks selected: their options are in the context bar.
  if (!cards.length && app.editor.list.every((u) => !(u instanceof CardElement) && !(u instanceof Frame))) return null

  // Clear of the cards' label rows above them.
  const above = spot.y - GAP - size.h - (cards.some((c) => kindView(c.kind).labelRow) && spot.w >= LABEL_MIN ? LABEL_ROW : 0)
  const below = spot.y + spot.h + GAP
  const top = above >= GAP ? above : below + size.h <= spot.vh - GAP ? below : GAP
  const left = Math.max(GAP, Math.min(spot.x + spot.w / 2 - size.w / 2, spot.vw - size.w - GAP))
  const more = () => {
    const r = moreRef.current?.firstElementChild?.getBoundingClientRect()
    if (r) openMenuAt?.(r.left, r.bottom + 4)
  }
  const card = cards.length === 1 ? sync.cards.get(cards[0].id) : undefined

  return (
    <div
      ref={bar}
      data-selection-toolbar
      className="absolute z-(--z-ui) material-bar flex items-center gap-0.5 p-1"
      style={{ left, top }}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {cards.length > 0 && <Actions stacks={cards} open={card ? openable(card) : null} />}
      <span ref={moreRef} className="contents">
        <IconButton icon={MoreHorizontal} label="More actions (the same as the right-click menu)" onClick={more} />
      </span>
    </div>
  )
}

/** A text button in the toolbar. `ai` makes it amber (an AI action that runs on a click). */
function Btn({ icon: I, children, title, onClick, disabled, ai, on }: { icon: ComponentType<{ className?: string }>; children: ReactNode; title?: string; onClick?: () => void; disabled?: boolean; ai?: boolean; on?: boolean }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        'bar-btn shrink-0 whitespace-nowrap',
        ai ? 'bg-ai/15 text-ai-fg hover:bg-ai/25 hover:text-ai-fg active:bg-ai/30' : on ? 'bar-btn-on' : 'text-fg-2 hover:text-fg',
      )}
    >
      <I className="size-3.5" />
      {children}
    </button>
  )
}

/** A toolbar button with a small panel under it. */
function Pop({ icon, label, title, disabled, children }: { icon: ComponentType<{ className?: string }>; label: ReactNode; title?: string; disabled?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const root = usePopover(open, () => setOpen(false))
  return (
    <div className="relative" ref={root}>
      <Btn icon={icon} title={title} disabled={disabled} on={open} onClick={() => setOpen((v) => !v)}>
        {label}
        <ChevronDown className="-ml-0.5 size-3 opacity-60" />
      </Btn>
      {open && <div className="popover absolute left-0 top-full z-10 mt-2 flex w-64 flex-col gap-2">{children(() => setOpen(false))}</div>}
    </div>
  )
}

/** The selection's toolbar buttons: the actions the list (cardActions) flags for the toolbar, in its order, so the
 *  toolbar and the menu offer the same things under the same rules. An open-able card also gets Edit (its kind's
 *  open view: a canvas mode, not a card action). */
/** The card's open view, when it has a toolbar entry and opens now (Edit). */
function openable(card: CardElement) {
  const b = mountedLeafer
  const view = kindView(card.stack.kind).open
  if (!b || !view?.toolbar || !view.opens(b, card)) return null
  return { view, run: () => openCard(b, card) }
}

function Actions({ stacks, open }: { stacks: BoardStack[]; open: ReturnType<typeof openable> }) {
  // Re-render when marks change (Apply marks counts them).
  useMarksOn(stacks[0])
  const actions = cardActions(stacks).flat().filter((a) => a.toolbar)
  return (
    <>
      {open && (
        <Btn icon={open.view.icon ?? PenTool} title={open.view.hint} onClick={open.run}>
          {open.view.label}
        </Btn>
      )}
      {actions.map((a) =>
        a.id === 'sheet' ? (
          <SheetPop key={a.label} ids={a.ids ?? []} />
        ) : (
          <Btn key={a.label} icon={a.icon ?? MoreHorizontal} ai={a.ai} disabled={a.disabled} title={[a.hint, a.keys && `(${a.keys})`].filter(Boolean).join(' ')} onClick={() => void a.run?.()}>
            {a.label}
          </Btn>
        ),
      )}
    </>
  )
}

function SheetPop({ ids }: { ids: string[] }) {
  const [unify, setUnify] = useState(true)
  return (
    <Pop icon={Layers} label="Make sheet" title="Draw them together on one sheet so they match, then give each card its matching version">
      {(close) => (
        <>
          <Toggle on={unify} onChange={setUnify} title="Shared materials, colours and rendering; each keeps its own differences (intact vs broken)">
            One family
          </Toggle>
          <button className="btn-ai justify-center" disabled={ids.length > 12} onClick={() => (makeSheet(ids, unify), close())}>
            Make sheet of {ids.length}
          </button>
          <div className="text-caption text-fg-faint">{ids.length > 12 ? 'Up to 12 items: select fewer.' : 'Up to 12 items.'}</div>
        </>
      )}
    </Pop>
  )
}
