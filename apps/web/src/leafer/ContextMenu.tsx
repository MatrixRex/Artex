/** The right-click menu on the Leafer board (tldraw had one built in). A right-click on something not selected
 *  selects it first; on empty board it clears the selection. Items depend on what is selected: the selected cards'
 *  actions (canvas/CardActions.tsx, the same list as the selection toolbar's ⋯, which opens this menu) and the board's
 *  own (clipboard, arrange, align, frames, zoom, delete). */
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import clsx from 'clsx'
import { Frame, PointerEvent, type App, type IUI } from 'leafer-editor'
import { isMark } from './marks'
import type { LeaferSync } from './sync'
import { hitsMark, useTools } from './tools'
import { hasMarkClipboard, type BoardActions } from './actions'
import type { VectorController } from './vector/session'
import { CardElement } from './card'
import { cardActions, type CardAction } from '../studio/CardActions'
import { studio } from '../studio/store'
import { mountedLeafer } from './LeaferCanvas'
import { openCard } from './openViews'
import { kindView } from '../kinds'
import { EMPTY_SIZES } from '../kinds/empty'
import { pickModelFiles } from '../kinds/model'
import { api } from '../lib/api'
import { MAX_LIVE, setPlayAll, usePlaying } from './live'
import { liveModules, toggleFrameModule, useProjectContext } from '../studio/context'

interface Open {
  x: number
  y: number
  /** Page point under the click (paste goes there). */
  page: { x: number; y: number }
  list: IUI[]
}

/** What a right-click at a point should select: a mark under it, else the card, else the frame (Leafer's own target
 *  for a right-click on a card in a frame is the frame). */
function pick(sync: LeaferSync, page: { x: number; y: number }, world: { x: number; y: number }): IUI | null {
  const card = sync.anyCardAt(page.x, page.y)
  const marks = [...sync.freeShapes(), ...(card ? card.marks.children : [])].reverse()
  return marks.find((m) => isMark(m) && hitsMark(m, world, 4)) ?? card ?? sync.frameAt(page.x, page.y)
}

/** Open the menu at a point on screen for the current selection (the selection toolbar's ⋯). */
export let openMenuAt: ((clientX: number, clientY: number) => void) | null = null

/** An empty card of a size centred on a page point (about 300 units on its long side), selected once it is there. */
function newEmptyAt(at: { x: number; y: number }, size: { w: number; h: number }) {
  const k = 300 / Math.max(size.w, size.h)
  const w = Math.round(size.w * k), h = Math.round(size.h * k)
  void api.newEmpty({ size, x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2), w, h, label: 'Card' }).then(
    ({ id }) => mountedLeafer?.tools.selectWhenThere(id),
    (e) => studio.set({ error: (e as Error).message }),
  )
}

export function ContextMenu({ app, sync, actions, vector }: { app: App; sync: LeaferSync; actions: BoardActions; vector: VectorController }) {
  const [open, setOpen] = useState<Open | null>(null)

  useEffect(() => {
    const id = app.on_(PointerEvent.MENU, (e: PointerEvent) => {
      if (useTools.getState().tool === 'paint') return
      const hit = pick(sync, e.getPagePoint(), { x: e.x, y: e.y })
      if (!hit) app.editor.cancel()
      else if (!app.editor.list.includes(hit)) app.editor.select(hit)
      const origin = e.origin as MouseEvent | undefined
      const r = app.view instanceof HTMLElement ? app.view.getBoundingClientRect() : { left: 0, top: 0 }
      setOpen({ x: (origin?.clientX ?? r.left + e.x) - r.left, y: (origin?.clientY ?? r.top + e.y) - r.top, page: e.getPagePoint(), list: [...app.editor.list] })
    })
    openMenuAt = (clientX, clientY) => {
      const r = app.view instanceof HTMLElement ? app.view.getBoundingClientRect() : { left: 0, top: 0 }
      setOpen({ x: clientX - r.left, y: clientY - r.top, page: app.getPagePointByClient({ clientX, clientY }), list: [...app.editor.list] })
    }
    return () => {
      app.off_(id)
      openMenuAt = null
    }
  }, [app])

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(null)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    addEventListener('keydown', onKey)
    addEventListener('blur', close)
    const ids = app.on_(['move', 'zoom'], close)
    return () => {
      removeEventListener('keydown', onKey)
      removeEventListener('blur', close)
      app.off_(ids)
    }
  }, [open, app])

  if (!open) return null
  const { list } = open
  const n = list.length
  const frame = n === 1 && list[0] instanceof Frame ? (list[0] as Frame) : null
  // Context modules a frame's pictures use (the always ones apply anyway).
  const ctx = useProjectContext.getState().ctx
  const frameId = frame ? String(frame.data?.frameId ?? '') : ''
  const frameMods = frameId ? liveModules(ctx).filter((m) => m.use !== 'always') : []
  const tied = ctx?.frames[frameId] ?? []
  const playAll = usePlaying.getState().playAll
  const hasLive = !!studio.get().board?.stacks.some((s) => kindView(s.kind).live)
  // One card: its kind's open view, unless it is open already (Edit).
  const one = n === 1 && list[0] instanceof CardElement ? (list[0] as CardElement) : null
  const b = mountedLeafer
  const ov = one && b ? kindView(one.stack.kind).open : undefined
  const opener = one && b && ov && ov.card() !== one.stack.id && ov.opens(b, one) ? { label: ov.label, run: () => openCard(b, one) } : null
  const { stacks } = studio.get()
  const cardEls = list.filter((u): u is CardElement => u instanceof CardElement)
  const cards = cardEls.map((c) => stacks[c.stack.id] ?? c.stack)
  const groups = cardActions(cards)
  const run = (fn: () => unknown) => () => {
    setOpen(null)
    void fn()
  }
  const action = (x: CardAction, i: number) => (
    <div key={i}>
      {x.sep && <Sep />}
      {x.sub ? (
        <Sub label={x.label} disabled={x.disabled}>{x.sub.map(action)}</Sub>
      ) : (
        <Item label={x.label} keys={x.keys} hint={x.hint} disabled={x.disabled} on={x.on} href={x.href} onClick={run(() => x.run?.())} />
      )}
    </div>
  )

  return (
    <div data-menu-root className="absolute inset-0 z-(--z-menu)" onPointerDown={() => setOpen(null)} onContextMenu={(e) => e.preventDefault()}>
      <Panel x={open.x} y={open.y}>
        {n === 0 ? (
          <>
            <Item label="Paste" keys="Ctrl+V" onClick={run(() => actions.paste(open.page))} />
            <Item label="Select all" keys="Ctrl+A" onClick={run(actions.selectAll)} />
            <Sep />
            <Sub label="New card">
              {EMPTY_SIZES.map((z) => (
                <Item key={z.label} label={z.label} hint={`${z.w} × ${z.h} px, empty`} onClick={run(() => newEmptyAt(open.page, z))} />
              ))}
            </Sub>
            <Item label="New vector card" onClick={run(() => vector.newCard(open.page))} />
            <Item label="New folder" hint="Sub-collection that releases image RAM when collapsed" onClick={run(() => b?.sync.addFolder(open.page.x, open.page.y, 'Pictures'))} />
            <Item label="Import SVG…" onClick={run(() => vector.pickSVG(open.page))} />
            <Item label="Import 3D model…" hint="GLB, GLTF, FBX, OBJ, STL, PLY, DAE, USDZ, 3MF" onClick={run(() => pickModelFiles(open.page))} />
            <Sep />
            <Item label="Undo" keys="Ctrl+Z" onClick={run(actions.undo)} />
            <Item label="Redo" keys="Ctrl+Shift+Z" onClick={run(actions.redo)} />
            <Sep />
            <Item label="Zoom to fit" keys="Shift+1" onClick={run(actions.zoomToFit)} />
            {hasLive && <Item label={playAll ? 'Play all: on (click to stop)' : 'Play all animations'} hint={`Every animation on screen plays (at most ${MAX_LIVE} at a time); otherwise the selected or hovered one`} onClick={run(() => setPlayAll(!playAll))} />}
          </>
        ) : (
          <>
            {opener && (
              <>
                <Item label={opener.label} keys="Double-click" onClick={run(opener.run)} />
                <Sep />
              </>
            )}
            <Item label="Cut" keys="Ctrl+X" onClick={run(actions.cut)} />
            <Item label="Copy" keys="Ctrl+C" onClick={run(actions.copy)} />
            <Item label="Paste" keys="Ctrl+V" disabled={false} onClick={run(() => actions.paste(open.page))} hint={hasMarkClipboard() ? 'copied marks' : undefined} />
            <Item label="Duplicate" keys="Ctrl+D" onClick={run(actions.duplicate)} />
            {n === 1 && <Item label="Copy as PNG" onClick={run(actions.copyPng)} />}
            {groups.map((g, i) => (
              <div key={i}>
                <Sep />
                {g.map(action)}
              </div>
            ))}
            <Sep />
            <Sub label="Arrange">
              <Item label="Bring to front" onClick={run(() => actions.arrange('front'))} />
              <Item label="Bring forward" onClick={run(() => actions.arrange('forward'))} />
              <Item label="Send backward" onClick={run(() => actions.arrange('backward'))} />
              <Item label="Send to back" onClick={run(() => actions.arrange('back'))} />
              {n >= 2 && (
                <>
                  <Sep />
                  <Item label="Pack" keys="Ctrl+P" onClick={run(actions.pack)} />
                </>
              )}
            </Sub>
            {n >= 2 && (
              <Sub label="Align">
                <Item label="Left" onClick={run(() => actions.align('left'))} />
                <Item label="Centres" onClick={run(() => actions.align('center'))} />
                <Item label="Right" onClick={run(() => actions.align('right'))} />
                <Sep />
                <Item label="Top" onClick={run(() => actions.align('top'))} />
                <Item label="Middles" onClick={run(() => actions.align('middle'))} />
                <Item label="Bottom" onClick={run(() => actions.align('bottom'))} />
                {n >= 3 && (
                  <>
                    <Sep />
                    <Item label="Distribute horizontally" onClick={run(() => actions.distribute('h'))} />
                    <Item label="Distribute vertically" onClick={run(() => actions.distribute('v'))} />
                  </>
                )}
              </Sub>
            )}
            {cardEls.length > 0 && (
              <>
                <Sep />
                <Item label="Move to folder" hint="Collapse into a folder and release image RAM" onClick={run(() => b?.sync.addFolder(0, 0, 'Pictures', cardEls, true))} />
              </>
            )}
            {frame && (
              <>
                <Sep />
                {frame.data?.collapsed ? (
                  <Item label="Expand folder" keys="Double-click" hint="Restore hidden cards onto the canvas" onClick={run(() => b?.sync.toggleFolder(frame, false))} />
                ) : (
                  <Item label="Collapse to folder" hint="Hide cards and release their image RAM" onClick={run(() => b?.sync.toggleFolder(frame, true))} />
                )}
                {!frame.data?.collapsed && <Item label="Fit frame to contents" onClick={run(() => actions.fitFrame(frame))} />}
                {!frame.data?.collapsed && frame.children.length >= 2 && <Item label="Pack contents" onClick={run(() => actions.packFrame(frame))} />}
                <Item label="Remove frame (keep cards)" onClick={run(() => actions.removeFrame(frame))} />
                {frameMods.length > 0 && (
                  <Sub label={tied.length ? `Context (${tied.length})` : 'Context'}>
                    {frameMods.map((m) => (
                      <Item key={`${m.folder}:${m.id}`} label={m.name} hint={`Pictures made in this frame use it${m.when ? `: ${m.when}` : ''}`} on={tied.includes(m.id)} onClick={run(() => toggleFrameModule(frameId, m.id))} />
                    ))}
                  </Sub>
                )}
              </>
            )}
            <Sep />
            <Item label="Zoom to selection" keys="F" onClick={run(actions.zoomToSelection)} />
            <Sep />
            <Item label="Delete" keys="Delete" danger onClick={run(actions.remove)} />
          </>
        )}
      </Panel>
    </div>
  )
}

/** Which submenu of a menu panel is open. Its rows (data-row) open theirs on hover, with Radix's safe triangle: once the
 *  pointer leaves the open submenu's row, the rows it crosses on its way to the submenu don't take over while it stays
 *  in the triangle from where it was to the submenu's near edge. The triangle narrows as it moves, and ends when the
 *  pointer leaves it or rests (then the row under it opens). */
const Level = createContext<{ open: string | null; setOpen: (id: string | null) => void }>({ open: null, setOpen: () => {} })

/** How long the pointer can rest inside the triangle before the row under it takes over (ms). */
const REST = 300

function useLevel() {
  const [open, setOpen] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const apex = useRef<{ x: number; y: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  // The row of this panel under an element (rows of a submenu inside it belong to that submenu's panel).
  const rowAt = (target: Element | null) => {
    let el = target?.closest<HTMLElement>('[data-row]') ?? null
    while (el && el.closest('[data-level]') !== ref.current) el = el.parentElement?.closest<HTMLElement>('[data-row]') ?? null
    return el
  }
  const settle = (row: HTMLElement | null) => row && setOpen(row.dataset.sub ?? null)
  const onPointerMove = (e: React.PointerEvent) => {
    const p = { x: e.clientX, y: e.clientY }
    const row = rowAt(e.target as Element)
    const openRow = open ? ref.current?.querySelector<HTMLElement>(`[data-sub="${open}"]`) : null
    clearTimeout(timer.current)
    if (openRow && row === openRow) {
      apex.current = p
      return
    }
    const sub = openRow?.querySelector(':scope > [data-level]')
    if (sub && apex.current && inTriangle(p, apex.current, sub.getBoundingClientRect())) {
      apex.current = p
      timer.current = setTimeout(() => {
        apex.current = null
        settle(rowAt(document.elementFromPoint(p.x, p.y)))
      }, REST)
      return
    }
    apex.current = null
    settle(row)
  }
  return { ref, onPointerMove, level: { open, setOpen } }
}

/** Whether a point is in the triangle from `a` to the near edge of a submenu (a few px of slack on each side). */
function inTriangle(p: { x: number; y: number }, a: { x: number; y: number }, r: DOMRect) {
  const right = r.left >= a.x
  const nx = right ? r.left : r.right
  const b = { x: a.x + (right ? -4 : 4), y: a.y }
  const t = { x: nx, y: r.top - 4 }
  const u = { x: nx, y: r.bottom + 4 }
  const side = (q: typeof p, v: typeof p, w: typeof p) => (w.x - v.x) * (q.y - v.y) - (w.y - v.y) * (q.x - v.x)
  const s1 = side(p, b, t), s2 = side(p, t, u), s3 = side(p, u, b)
  return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)
}

/** A menu panel kept inside the board. */
function Panel({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const { ref, onPointerMove, level } = useLevel()
  const [pos, setPos] = useState({ x, y })
  useLayoutEffect(() => {
    const el = ref.current
    const box = el?.parentElement?.getBoundingClientRect()
    if (!el || !box) return
    const r = el.getBoundingClientRect()
    setPos({ x: Math.max(4, Math.min(x, box.width - r.width - 4)), y: Math.max(4, Math.min(y, box.height - r.height - 4)) })
  }, [x, y])
  return (
    <div ref={ref} data-level className="menu absolute min-w-52" style={{ left: pos.x, top: pos.y }} onPointerDown={(e) => e.stopPropagation()} onPointerMove={onPointerMove}>
      <Level.Provider value={level}>{children}</Level.Provider>
    </div>
  )
}

/** A row. A short hint shows after the label; a long one is its tooltip. A link (downloads) closes the menu too. `on`
 *  marks the current choice. */
function Item({ label, keys, onClick, disabled, danger, on, hint, href }: { label: string; keys?: string; onClick: () => void; disabled?: boolean; danger?: boolean; on?: boolean; hint?: string; href?: string }) {
  const short = hint && hint.length <= 24
  const cls = clsx('menu-item group gap-6', on && 'menu-item-on', danger && 'text-danger hover:bg-danger hover:text-on-accent')
  const body = (
    <>
      <span className="flex-1">
        {label}
        {short && <span className="ml-1 text-caption text-fg-faint group-hover:text-on-accent/70">({hint})</span>}
      </span>
      {keys && <span className="text-callout text-fg-faint group-hover:text-on-accent/70">{keys}</span>}
    </>
  )
  return href ? (
    <a data-row className={cls} href={href} title={short ? undefined : hint} onClick={onClick}>
      {body}
    </a>
  ) : (
    <button data-row className={cls} disabled={disabled} title={short ? undefined : hint} onClick={onClick}>
      {body}
    </button>
  )
}

/** A submenu, kept inside the board: it opens to the left (and moves up) when there is no room. Its panel opens it
 *  (Level). */
function Sub({ label, disabled, children }: { label: string; disabled?: boolean; children: ReactNode }) {
  const id = useId()
  const parent = useContext(Level)
  const open = parent.open === id
  const { ref, onPointerMove, level } = useLevel()
  const [flip, setFlip] = useState({ x: false, y: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    const box = el?.closest('[data-menu-root]')?.getBoundingClientRect()
    if (!open || !el || !box) return
    const r = el.getBoundingClientRect()
    setFlip({ x: r.right > box.right - 4, y: Math.min(0, box.bottom - 4 - r.bottom) })
  }, [open])
  return (
    <div data-row data-sub={disabled ? undefined : id} className="relative">
      <button className={clsx('menu-item group', open && 'bg-sel text-on-accent')} disabled={disabled} onClick={() => parent.setOpen(id)}>
        <span className="flex-1">{label}</span>
        <ChevronRight className={clsx('size-3', open ? 'text-on-accent' : 'text-fg-faint group-hover:text-on-accent')} />
      </button>
      {open && (
        <div ref={ref} data-level className={clsx('menu absolute z-10 min-w-50', flip.x ? 'right-full -mr-1' : 'left-full -ml-1')} style={{ top: flip.y }} onPointerMove={onPointerMove}>
          <Level.Provider value={level}>{children}</Level.Provider>
        </div>
      )}
    </div>
  )
}

function Sep() {
  return <div className="menu-sep" />
}
