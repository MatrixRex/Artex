/** The box drawn around what Pack just packed. Drag a side or corner to re-pack into the new size (a side sets the
 *  width, the top or bottom the height, a corner the width); drag inside to move the block. Each drag is one undo step.
 *  It goes when something is selected, the board is clicked, a tool is picked, Escape, or undo/redo. */
import { useEffect, useRef, useState } from 'react'
import { EditorEvent, PointerEvent, type App } from 'leafer-editor'
import clsx from 'clsx'
import type { LeaferSync } from './sync'
import { afterRender } from './afterRender'
import { useTools } from './tools'
import { usePackBox, type BoardActions, type PackHandle, type PackSet } from './actions'

type Rect = { x: number; y: number; w: number; h: number }

const HANDLES: { h: PackHandle; cls: string; cursor: string }[] = [
  { h: 'nw', cls: '-left-1 -top-1', cursor: 'nwse-resize' },
  { h: 'n', cls: 'left-1/2 -top-1 -translate-x-1/2', cursor: 'ns-resize' },
  { h: 'ne', cls: '-right-1 -top-1', cursor: 'nesw-resize' },
  { h: 'e', cls: '-right-1 top-1/2 -translate-y-1/2', cursor: 'ew-resize' },
  { h: 'se', cls: '-right-1 -bottom-1', cursor: 'nwse-resize' },
  { h: 's', cls: 'left-1/2 -bottom-1 -translate-x-1/2', cursor: 'ns-resize' },
  { h: 'sw', cls: '-left-1 -bottom-1', cursor: 'nesw-resize' },
  { h: 'w', cls: '-left-1 top-1/2 -translate-y-1/2', cursor: 'ew-resize' },
]

/** Screen box (board view coordinates) around the packed elements. */
function measure(set: PackSet): Rect | null {
  const live = set.items.filter((u) => u.parent)
  if (!live.length) return null
  const bs = live.map((u) => u.worldBoxBounds)
  const x = Math.min(...bs.map((b) => b.x))
  const y = Math.min(...bs.map((b) => b.y))
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.width)) - x, h: Math.max(...bs.map((b) => b.y + b.height)) - y }
}

export function PackBox({ app, sync, actions }: { app: App; sync: LeaferSync; actions: BoardActions }) {
  const pack = usePackBox((s) => s.pack)
  const [box, setBox] = useState<Rect | null>(null)
  /** While a side or corner is dragged: the box the pointer has drawn (the block re-packs to fit it). */
  const [target, setTarget] = useState<Rect | null>(null)
  const drag = useRef<{ handle: PackHandle | 'move'; start: Rect; px: number; py: number; last: { x: number; y: number } } | null>(null)

  // Follow the camera and the elements.
  useEffect(() => {
    if (!pack) return setBox(null)
    return afterRender(app, () => {
      const r = measure(pack)
      if (!r) return actions.endPack()
      setBox(r)
    })
  }, [app, pack, actions])

  // Ways it goes away.
  useEffect(() => {
    if (!pack) return
    const onSelect = () => app.editor.list.length && actions.endPack()
    app.editor.on(EditorEvent.SELECT, onSelect)
    const downId = app.on_(PointerEvent.DOWN, () => actions.endPack())
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && actions.endPack()
    addEventListener('keydown', onKey)
    const unsub = useTools.subscribe((s, prev) => s.tool !== prev.tool && actions.endPack())
    return () => {
      app.editor.off(EditorEvent.SELECT, onSelect)
      app.off_(downId)
      removeEventListener('keydown', onKey)
      unsub()
    }
  }, [app, pack, actions])

  if (!pack || !box) return null
  const els = () => [...pack.items, ...(pack.frame ? [pack.frame, ...pack.frame.children] : [])]

  const begin = (handle: PackHandle | 'move') => (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    sync.history.beginGesture(els())
    drag.current = { handle, start: box, px: e.clientX, py: e.clientY, last: { x: e.clientX, y: e.clientY } }
  }

  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const k = app.tree.zoomLayer.scaleX || 1
    if (d.handle === 'move') {
      actions.movePacked(pack, (e.clientX - d.last.x) / k, (e.clientY - d.last.y) / k)
      d.last = { x: e.clientX, y: e.clientY }
      return
    }
    const dx = e.clientX - d.px
    const dy = e.clientY - d.py
    const h = d.handle
    const MIN = 24
    let { x, y, w, h: ht } = d.start
    if (h.includes('e')) w = Math.max(MIN, w + dx)
    if (h.includes('w')) {
      w = Math.max(MIN, w - dx)
      x = d.start.x + d.start.w - w
    }
    if (h.includes('s')) ht = Math.max(MIN, ht + dy)
    if (h.includes('n')) {
      ht = Math.max(MIN, ht - dy)
      y = d.start.y + d.start.h - ht
    }
    const r = { x, y, w, h: ht }
    setTarget(r)
    // View → page.
    const l = app.tree.zoomLayer
    actions.repack(pack, { x: (x - (l.x ?? 0)) / k, y: (y - (l.y ?? 0)) / k, w: w / k, h: ht / k }, h)
  }

  const end = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    // A click inside without a drag lets go of the box.
    if (d.handle === 'move' && Math.hypot(e.clientX - d.px, e.clientY - d.py) < 3) actions.endPack()
    setTarget(null)
    sync.history.endGesture()
    els().forEach((u) => sync.touch(u))
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-(--z-ui-top) overflow-hidden">
      {target && <div className="absolute border border-dashed border-sel/70" style={{ left: target.x, top: target.y, width: target.w, height: target.h }} />}
      <div
        className="pointer-events-auto absolute cursor-move border border-sel bg-sel/5"
        style={{ left: box.x - 6, top: box.y - 6, width: box.w + 12, height: box.h + 12 }}
        title="Drag a side or corner to re-pack into that size; drag inside to move"
        onPointerDown={begin('move')}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onContextMenu={(e) => e.preventDefault()}
        // Wheel zoom and pan still reach the board.
        onWheel={(e) => app.view instanceof HTMLElement && app.view.dispatchEvent(new WheelEvent('wheel', e.nativeEvent))}
      >
        {HANDLES.map(({ h, cls, cursor }) => (
          <div
            key={h}
            // Its pointer moves reach the box (pointer capture), which runs the drag.
            className={clsx('absolute size-[7px] rounded-[1px] border border-sel bg-fg', cls)} // ui-allow: a 7 px resize handle's 1 px corner, as Leafer draws its own
            style={{ cursor }}
            onPointerDown={begin(h)}
          />
        ))}
      </div>
    </div>
  )
}
