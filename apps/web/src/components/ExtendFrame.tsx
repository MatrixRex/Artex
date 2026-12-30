import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { fileUrl } from '../lib/api'
import type { BoardImage } from '../lib/types'

/** Space to add on each side, in % of the image's width (left, right) or height (top, bottom). */
export type Ext = { left: number; right: number; top: number; bottom: number }

export const MAX_EXT = 200
const PAD = 48 // room around the frame, px
type Handle = 'l' | 'r' | 't' | 'b' | 'tl' | 'tr' | 'bl' | 'br'
const HANDLES: { h: Handle; x: number; y: number; cursor: string }[] = [
  { h: 'tl', x: 0, y: 0, cursor: 'nwse-resize' },
  { h: 't', x: 0.5, y: 0, cursor: 'ns-resize' },
  { h: 'tr', x: 1, y: 0, cursor: 'nesw-resize' },
  { h: 'r', x: 1, y: 0.5, cursor: 'ew-resize' },
  { h: 'br', x: 1, y: 1, cursor: 'nwse-resize' },
  { h: 'b', x: 0.5, y: 1, cursor: 'ns-resize' },
  { h: 'bl', x: 0, y: 1, cursor: 'nesw-resize' },
  { h: 'l', x: 0, y: 0.5, cursor: 'ew-resize' },
]

/** The area the AI fills: diagonal stripes in two surface greys. */
const HATCH = 'repeating-linear-gradient(45deg, var(--color-canvas) 0 8px, var(--color-panel) 8px 16px)'

const clampExt = (v: number) => Math.max(0, Math.min(MAX_EXT, Math.round(v)))

/** The smallest canvas of aspect `ratio` (w / h) around the image, with the image centred. */
export function extForAspect(img: { w: number; h: number }, ratio: number): Ext {
  if (img.w / img.h < ratio) {
    const side = ((img.h * ratio) / img.w - 1) * 50
    return { left: clampExt(side), right: clampExt(side), top: 0, bottom: 0 }
  }
  const side = (img.w / ratio / img.h - 1) * 50
  return { left: 0, right: 0, top: clampExt(side), bottom: clampExt(side) }
}

/** The image inside its new, larger canvas. Drag the frame's edges or corners to make room (Shift: both opposite
 *  sides at once); the hatched area is what the AI fills. */
export function ExtendFrame({ img, ext, onChange }: { img: BoardImage; ext: Ext; onChange: (e: Ext) => void }) {
  const wrap = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ w: 0, h: 0 })
  // While dragging, the scale and the image's place stay put so the handle stays under the pointer.
  const [drag, setDrag] = useState<{ handle: Handle; x: number; y: number; start: Ext; scale: number; imgX: number; imgY: number } | null>(null)

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setView({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const W = img.w * (1 + (ext.left + ext.right) / 100)
  const H = img.h * (1 + (ext.top + ext.bottom) / 100)
  const fit = Math.max(0.01, Math.min((view.w - PAD * 2) / W, (view.h - PAD * 2) / H))
  const scale = drag?.scale ?? fit
  const iw = img.w * scale
  const ih = img.h * scale
  const px = { left: (ext.left / 100) * img.w, right: (ext.right / 100) * img.w, top: (ext.top / 100) * img.h, bottom: (ext.bottom / 100) * img.h }
  const fw = W * scale
  const fh = H * scale
  const fx = drag ? drag.imgX - px.left * scale : (view.w - fw) / 2
  const fy = drag ? drag.imgY - px.top * scale : (view.h - fh) / 2

  function move(e: React.PointerEvent) {
    if (!drag) return
    const dx = (e.clientX - drag.x) / (img.w * scale) * 100
    const dy = (e.clientY - drag.y) / (img.h * scale) * 100
    const s = drag.start
    const next = { ...s }
    if (drag.handle.includes('l')) next.left = clampExt(s.left - dx)
    if (drag.handle.includes('r')) next.right = clampExt(s.right + dx)
    if (drag.handle.includes('t')) next.top = clampExt(s.top - dy)
    if (drag.handle.includes('b')) next.bottom = clampExt(s.bottom + dy)
    if (e.shiftKey) {
      if (drag.handle.includes('l')) next.right = next.left
      if (drag.handle.includes('r')) next.left = next.right
      if (drag.handle.includes('t')) next.bottom = next.top
      if (drag.handle.includes('b')) next.top = next.bottom
    }
    onChange(next)
  }

  const label = (text: string, style: React.CSSProperties) => (
    <div className="pointer-events-none absolute grid place-items-center" style={style}>
      <span className="rounded-inner bg-scrim/60 px-2 py-0.5 text-caption font-medium text-sel-fg">{text}</span>
    </div>
  )

  return (
    <div ref={wrap} className="relative h-full w-full touch-none select-none overflow-hidden">
      {view.w > 0 && (
        <div
          className={clsx(
            'absolute border-2 border-dashed border-sel/80',
            !drag && 'transition-all',
          )}
          style={{ left: fx, top: fy, width: fw, height: fh, backgroundImage: HATCH }}
        >
          <img
            src={fileUrl(img.file)}
            draggable={false}
            className={clsx('checker absolute object-fill ring-1 ring-line-strong', !drag && 'transition-all')}
            style={{ left: px.left * scale, top: px.top * scale, width: iw, height: ih }}
          />
          {px.left > 0 && label(`+${Math.round(px.left)} px`, { left: 0, top: 0, width: px.left * scale, height: fh })}
          {px.right > 0 && label(`+${Math.round(px.right)} px`, { right: 0, top: 0, width: px.right * scale, height: fh })}
          {px.top > 0 && label(`+${Math.round(px.top)} px`, { left: px.left * scale, top: 0, width: iw, height: px.top * scale })}
          {px.bottom > 0 && label(`+${Math.round(px.bottom)} px`, { left: px.left * scale, bottom: 0, width: iw, height: px.bottom * scale })}
          <div className="pointer-events-none absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap text-callout text-fg-2">
            {Math.round(W)} × {Math.round(H)} px
          </div>
          {HANDLES.map(({ h, x, y, cursor }) => (
            <div
              key={h}
              className="absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-xs border-2 border-sel bg-canvas transition-colors hover:bg-sel"
              style={{ left: `${x * 100}%`, top: `${y * 100}%`, cursor }}
              onPointerDown={(e) => {
                e.preventDefault()
                ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
                setDrag({ handle: h, x: e.clientX, y: e.clientY, start: ext, scale, imgX: fx + px.left * scale, imgY: fy + px.top * scale })
              }}
              onPointerMove={move}
              onPointerUp={() => setDrag(null)}
              onPointerCancel={() => setDrag(null)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
