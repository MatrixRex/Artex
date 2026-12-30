/** React parts over the Leafer board, measured after each render (in its frame: afterRender.ts) so they follow the canvas:
 *  - a card's label row above it at a fixed size on screen (name, status badges, version stepper), as Figma's frame
 *    names, for cards at least LABEL_MIN wide on screen;
 *  - live controls (Busy with Stop, a note's formatted text, the kind's in-card controls: KindView.controls) for cards
 *    big enough to use them (card.ts OVERLAY_MIN);
 *  - for a working card too small for those, a spinner over a shimmer (BusyFar), so it reads as working far out.
 *  Cards off screen or small get nothing and both lists are capped, so a big board stays cheap. The live controls are cut
 *  where a card drawn above covers the card, so a card put over a chat hides its text as it hides the chat. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { EditorEvent, type App, type IUI } from 'leafer-editor'
import clsx from 'clsx'
import { Box, Check, ChevronsDown, ChevronsUp } from 'lucide-react'
import { kindSpec, type BoardStack } from '../lib/types'
import { Busy, BusyFar, VersionStepper } from '../components/CardParts'
import { useStudio } from '../studio/store'
import { setExpanded, useExpanded } from '../studio/versionColumns'
import { VersionColumn } from '../components/VersionColumn'
import { CardElement, OVERLAY_MIN } from './card'
import { kindView } from '../kinds'
import type { LeaferSync } from './sync'
import { afterRender } from './afterRender'

interface Placed {
  id: string
  x: number
  y: number
  w: number
  h: number
  k: number
  /** Gets the label row. */
  label: boolean
  /** Another card is where its label row goes: the row shows only while this card is selected or hovered. */
  crowded: boolean
  /** Shows its versions in a column under it (expanded versions). */
  col: boolean
  /** Gets the live controls. */
  full: boolean
  /** Too small for the live controls but working: gets BusyFar. */
  busy: boolean
  /** Where cards drawn above it cover it (screen px, inside its box): its live controls are cut there. */
  covered: Rect[]
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Cards narrower than this on screen (CSS px) get no label. */
export const LABEL_MIN = 72
/** Screen space the label row takes above a card (its 16 px and a 2 px gap), also kept clear by the selection toolbar. */
export const LABEL_ROW = 18
const MAX_LABELS = 200
const MAX_FULL = 60
const MAX_BUSY = 100

export function CardOverlays({ app, sync }: { app: App; sync: LeaferSync }) {
  const [placed, setPlaced] = useState<Placed[]>([])
  const stacks = useStudio((s) => s.stacks)
  const selected = useStudio((s) => s.selected)
  const hover = useHover(app)
  const expanded = useExpanded()
  const open = useRef(expanded)
  open.current = expanded

  useEffect(() => {
    const measure = () => {
      const view = app.tree.canvas.bounds
      const out: Placed[] = []
      // Every card on screen, for the crowding and cover checks, with its place in the drawing order.
      const shown: { x: number; y: number; r: number; b: number; z: number }[] = []
      const z = drawOrder(app)
      let labels = 0
      let full = 0
      let busy = 0
      for (const [id, card] of sync.cards) {
        if (!card.visible) continue
        const b = card.worldBoxBounds
        // An expanded card's column runs down from it: the card may be above the view with its column in it.
        const col = open.current.includes(id) && card.stack.versions > 1 && b.width >= 40
        const colBottom = col ? b.y + b.height + (card.stack.versions - 1) * (b.height + Math.max(4, 8 * (b.width / (card.width || 1)))) + 8 : 0
        if (b.x > view.width || b.y - LABEL_ROW > view.height || b.x + b.width < 0 || (b.y + b.height < 0 && colBottom < 0)) continue
        if (b.y + b.height < 0 && !col) continue
        shown.push({ x: b.x, y: b.y, r: b.x + b.width, b: b.y + b.height, z: z.get(card) ?? 0 })
        const wantsLabel = kindView(card.stack.kind).labelRow && b.width >= LABEL_MIN && labels < MAX_LABELS
        const wantsFull = b.width >= OVERLAY_MIN && full < MAX_FULL && b.y <= view.height
        const wantsBusy = !wantsFull && card.stack.busy && busy < MAX_BUSY
        if (!wantsLabel && !wantsFull && !wantsBusy && !col) continue
        if (wantsLabel) labels++
        if (wantsFull) full++
        if (wantsBusy) busy++
        out.push({ id, x: b.x, y: b.y, w: b.width, h: b.height, k: b.width / (card.width || 1), label: wantsLabel, crowded: false, col, full: wantsFull, busy: wantsBusy, covered: [] })
      }
      for (const p of out) {
        if (!p.full && !p.busy) continue
        const at = z.get(sync.cards.get(p.id)!) ?? 0
        for (const o of shown) {
          if (o.z <= at) continue
          const x = Math.max(p.x, o.x)
          const y = Math.max(p.y, o.y)
          const r = Math.min(p.x + p.w, o.r)
          const b = Math.min(p.y + p.h, o.b)
          if (r > x && b > y) p.covered.push({ x, y, w: r - x, h: b - y })
        }
      }
      for (const p of out) {
        if (!p.label) continue
        const top = p.y - LABEL_ROW
        p.crowded = shown.some((o) => o.x < p.x + p.w && o.r > p.x && o.y < p.y - 1 && o.b > top)
      }
      setPlaced((prev) => (same(prev, out) ? prev : out))
    }
    return afterRender(app, measure)
  }, [app, sync, expanded])

  // Ctrl/Cmd+wheel over a label row or in-card control zooms the board, never the browser page.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = root.current
    const board = app.view
    if (!el || !(board instanceof HTMLElement)) return
    const onWheel = (e: WheelEvent) => {
      // Over a version tile the wheel pans or zooms the board as it does elsewhere on it.
      if (!e.ctrlKey && !e.metaKey && !(e.target instanceof Element && e.target.closest('[data-version-column]'))) return
      e.preventDefault()
      board.dispatchEvent(new WheelEvent('wheel', e))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [app])

  return (
    <div ref={root} className="pointer-events-none absolute inset-0 overflow-hidden">
      {placed.map((p) => {
        const s = stacks[p.id]
        if (!s) return null
        const far = p.busy && s.busy && (
          <Uncovered p={p}>
            <BusyFar x={p.x} y={p.y} w={p.w} h={p.h} r={Math.min(8 * p.k, p.w / 12)} />
          </Uncovered>
        )
        const column = p.col && <VersionColumn s={s} box={p} viewH={root.current?.clientHeight ?? 4000} />
        const Own = kindView(s.kind).overlay
        if (Own) {
          return (
            <div key={p.id}>
              {column}
              {p.full && (
                <Uncovered p={p}>
                  <Own s={s} box={p} selected={selected.includes(s.id)} />
                </Uncovered>
              )}
              {far}
            </div>
          )
        }
        const on = selected.includes(s.id) || hover.id === s.id
        const Controls = kindView(s.kind).controls
        return (
          <div key={p.id}>
            {column}
            {p.label && (!p.crowded || on) && <CardLabel s={s} p={p} on={on} keep={hover.keep} />}
            {p.full && (
              <Uncovered p={p}>
                {Controls && !s.busy && <Controls s={s} box={p} selected={selected.includes(s.id)} />}
                {s.busy && (
                  // The card's corners: min(8, width / 12) card units (card.ts).
                  <div className="absolute overflow-hidden" style={{ left: p.x, top: p.y, width: p.w, height: p.h, borderRadius: Math.min(8 * p.k, p.w / 12) }}>
                    <Busy text={s.status || (s.image ? 'Working…' : 'Generating…')} stack={s.id} />
                  </div>
                )}
              </Uncovered>
            )}
            {far}
          </div>
        )
      })}
    </div>
  )
}

/** A card's live controls, cut where cards drawn above it cover it (the cut parts take no clicks either, so they go to
 *  the card on top). */
function Uncovered({ p, children }: { p: Placed; children: ReactNode }) {
  // What is left of the board's view once the covered parts are taken out, as rectangles (a path of them, all wound the
  // same way, fills their union).
  let left: Rect[] = [{ x: -1e5, y: -1e5, w: 2e5, h: 2e5 }]
  for (const c of p.covered) left = left.flatMap((r) => cut(r, c))
  const path = p.covered.length ? left.map((r) => `M${r.x} ${r.y}h${r.w}v${r.h}h${-r.w}Z`).join('') : ''
  return (
    <div className="absolute inset-0" style={{ clipPath: path ? `path('${path}')` : undefined }}>
      {children}
    </div>
  )
}

/** `r` without `c`: up to four rectangles (above, below, left and right of it). */
function cut(r: Rect, c: Rect): Rect[] {
  const x = Math.max(r.x, c.x)
  const y = Math.max(r.y, c.y)
  const right = Math.min(r.x + r.w, c.x + c.w)
  const bottom = Math.min(r.y + r.h, c.y + c.h)
  if (right <= x || bottom <= y) return [r]
  const out: Rect[] = []
  if (y > r.y) out.push({ x: r.x, y: r.y, w: r.w, h: y - r.y })
  if (bottom < r.y + r.h) out.push({ x: r.x, y: bottom, w: r.w, h: r.y + r.h - bottom })
  if (x > r.x) out.push({ x: r.x, y, w: x - r.x, h: bottom - y })
  if (right < r.x + r.w) out.push({ x: right, y, w: r.x + r.w - right, h: bottom - y })
  return out
}

/** Each card's place in the drawing order (higher is drawn later, over the lower ones): the board's children in order,
 *  a frame's cards right after the frame. */
function drawOrder(app: App) {
  const z = new Map<IUI, number>()
  let i = 0
  for (const u of app.tree.children) {
    z.set(u, i++)
    if (!(u instanceof CardElement)) for (const c of u.children ?? []) z.set(c, i++)
  }
  return z
}

/** The row above a card: an icon for its kind (as the Inspector's header), its name (truncated to the card's width; bright when selected or hovered), then status badges
 *  and the version stepper, whose arrows show while the card is selected or hovered (or one of them has focus). */
function CardLabel({ s, p, on, keep }: { s: BoardStack; p: Placed; on: boolean; keep: (id: string | null) => void }) {
  const model = s.model_status ? (/ready/i.test(s.model_status) ? 'text-sel-fg' : /fail/i.test(s.model_status) ? 'text-danger' : 'text-fg-muted') : ''
  const Kind = kindView(s.kind).icon
  return (
    <div className="absolute flex h-4 items-center gap-1 text-caption leading-4" style={{ left: p.x, top: p.y - LABEL_ROW, width: p.w }}>
      <Kind className={clsx('size-3 shrink-0', on ? 'text-fg-muted' : 'text-fg-faint')} aria-label={kindSpec(s.kind).label} />
      <span className={clsx('min-w-0 truncate', on ? 'text-fg' : s.label ? 'text-fg-muted' : 'text-fg-faint')}>{s.label || s.image?.prompt || s.id}</span>
      <span className="pointer-events-auto ml-auto flex shrink-0 items-center gap-1" onPointerEnter={() => keep(s.id)} onPointerLeave={() => keep(null)}>
        {s.error && !s.busy && <span className="font-semibold text-danger" title={s.error}>!</span>}
        {model && <Box className={clsx('size-3', model)} aria-label={`3D: ${s.model_status}`} />}
        {s.final &&
          (p.w >= 120 ? (
            <span className="rounded-xs bg-success/15 px-1 font-medium text-success" title="Final: done, picked for a batch export">Final</span>
          ) : (
            <Check className="size-3 text-success" aria-label="Final" />
          ))}
        {s.versions > 1 && (p.col || on || p.w >= 120) && (
          <button
            className={clsx('grid size-4 place-items-center rounded-inner transition hover:bg-hover hover:text-fg active:bg-press', p.col ? 'text-sel-fg' : on ? 'text-fg-muted' : 'text-fg-faint')}
            title={p.col ? 'Collapse the versions: show only the current one' : 'Expand the versions: every version in a column under the card'}
            aria-label={p.col ? 'Collapse versions' : 'Expand versions'}
            aria-pressed={p.col}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setExpanded([s.id], !p.col)}
          >
            {p.col ? <ChevronsUp className="size-3.5" /> : <ChevronsDown className="size-3.5" />}
          </button>
        )}
        {s.versions > 1 && (on || p.w >= 120) && <VersionStepper s={s} active={on} />}
      </span>
    </div>
  )
}

/** The card under the pointer (Leafer's hover, which skips the selection), kept while the pointer is on its label row's
 *  controls and for a moment after it leaves the card, so the pointer can reach the stepper above it. */
function useHover(app: App) {
  const [id, setId] = useState<string | null>(null)
  const at = useRef({ card: null as string | null, row: null as string | null, timer: 0 })
  const [keep] = useState(() => (row: string | null) => {
    at.current.row = row
    update()
  })
  const update = () => {
    const a = at.current
    clearTimeout(a.timer)
    const now = a.row ?? a.card
    if (now) setId(now)
    else a.timer = window.setTimeout(() => setId(null), 300)
  }
  useEffect(() => {
    const onHover = () => {
      let u: IUI | undefined | null = app.editor.hoverTarget
      while (u && !(u instanceof CardElement)) u = u.parent
      at.current.card = u instanceof CardElement ? u.stack.id : null
      update()
    }
    app.editor.on(EditorEvent.HOVER, onHover)
    return () => {
      app.editor.off(EditorEvent.HOVER, onHover)
      clearTimeout(at.current.timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app])
  return { id, keep }
}

function same(a: Placed[], b: Placed[]) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const p = a[i]
    const q = b[i]
    if (p.covered.length !== q.covered.length || p.covered.some((c, j) => c.x !== q.covered[j].x || c.y !== q.covered[j].y || c.w !== q.covered[j].w || c.h !== q.covered[j].h)) return false
    if (p.id !== q.id || p.label !== q.label || p.crowded !== q.crowded || p.col !== q.col || p.full !== q.full || p.busy !== q.busy || Math.abs(p.x - q.x) > 0.5 || Math.abs(p.y - q.y) > 0.5 || Math.abs(p.w - q.w) > 0.5 || Math.abs(p.h - q.h) > 0.5) return false
  }
  return true
}
