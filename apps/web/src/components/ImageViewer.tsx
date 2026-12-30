import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { loadBitmap } from '../lib/image'
import { imageEffectFilter, withImageEffects } from '../lib/imageProcess'
import type { ImageEffects } from '../lib/types'

export interface Pt {
  x: number // 0-1 across the image
  y: number // 0-1 down the image
}

interface Props {
  path: string
  bust?: string | number
  /** Drawn over the image in image space; size is the image's pixel size, scale the current zoom. */
  overlay?: (size: { w: number; h: number }, scale: number) => ReactNode
  onToolDown?: (p: Pt, e: React.PointerEvent) => void
  onToolMove?: (p: Pt, e: React.PointerEvent) => void
  onToolUp?: (p: Pt, e: React.PointerEvent) => void
  /** Where the pointer is over the viewer (null: it left), e.g. for a brush outline. */
  onHover?: (p: Pt | null) => void
  cursor?: string
  checker?: boolean
  effects?: ImageEffects | null
}

/** Image with wheel zoom (around the cursor) and pan (middle / right drag, or Space + drag). */
export function ImageViewer({ path, bust, overlay, onToolDown, onToolMove, onToolUp, onHover, cursor, checker, effects }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [view, setView] = useState({ s: 1, x: 0, y: 0 })
  const pan = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  const tool = useRef(false)
  const space = useRef(false)
  const [error, setError] = useState('')

  const filter = imageEffectFilter(effects)
  useEffect(() => {
    let alive = true
    setError('')
    loadBitmap(path, bust)
      .then((bmp) => {
        if (!alive || !canvas.current) return
        canvas.current.width = bmp.width
        canvas.current.height = bmp.height
        const ctx = canvas.current.getContext('2d')!
        withImageEffects(ctx, effects, () => ctx.drawImage(bmp, 0, 0))
        setSize((old) => (old && old.w === bmp.width && old.h === bmp.height ? old : { w: bmp.width, h: bmp.height }))
      })
      .catch((e) => alive && setError(e.message))
    return () => {
      alive = false
    }
  }, [path, bust, filter])

  const fit = useCallback(() => {
    if (!size || !host.current) return
    const r = host.current.getBoundingClientRect()
    const s = Math.min(r.width / size.w, r.height / size.h) * 0.95
    setView({ s, x: (r.width - size.w * s) / 2, y: (r.height - size.h * s) / 2 })
  }, [size])

  useLayoutEffect(fit, [fit])

  // Refit when the viewer is resized (side panels opening/closing, window resize).
  useEffect(() => {
    const el = host.current
    if (!el) return
    let first = true
    const ro = new ResizeObserver(() => {
      if (first) first = false
      else fit()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [fit])

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
        space.current = true
        e.preventDefault()
      }
      if (e.key === 'f' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) fit()
    }
    const up = (e: KeyboardEvent) => e.code === 'Space' && (space.current = false)
    addEventListener('keydown', down)
    addEventListener('keyup', up)
    return () => {
      removeEventListener('keydown', down)
      removeEventListener('keyup', up)
    }
  }, [fit])

  useEffect(() => {
    const el = host.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const mx = e.clientX - r.left
      const my = e.clientY - r.top
      setView((v) => {
        const s = Math.min(20, Math.max(0.05, v.s * Math.exp(-e.deltaY * 0.0015)))
        return { s, x: mx - ((mx - v.x) * s) / v.s, y: my - ((my - v.y) * s) / v.s }
      })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  const toImage = (e: React.PointerEvent): Pt => {
    const r = host.current!.getBoundingClientRect()
    return {
      x: (e.clientX - r.left - view.x) / view.s / (size?.w ?? 1),
      y: (e.clientY - r.top - view.y) / view.s / (size?.h ?? 1),
    }
  }

  return (
    <div
      ref={host}
      className="relative h-full w-full overflow-hidden select-none"
      style={{ cursor: pan.current ? 'grabbing' : cursor ?? 'default', touchAction: 'none' }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        ;(e.target as Element).setPointerCapture?.(e.pointerId)
        if (e.button === 1 || e.button === 2 || (e.button === 0 && space.current) || !onToolDown) {
          pan.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
        } else if (e.button === 0) {
          tool.current = true
          onToolDown(toImage(e), e)
        }
      }}
      onPointerMove={(e) => {
        if (pan.current) {
          const p = pan.current
          setView((v) => ({ ...v, x: p.vx + e.clientX - p.x, y: p.vy + e.clientY - p.y }))
        } else if (tool.current) onToolMove?.(toImage(e), e)
        onHover?.(toImage(e))
      }}
      onPointerLeave={() => onHover?.(null)}
      onPointerUp={(e) => {
        if (pan.current) pan.current = null
        else if (tool.current) {
          tool.current = false
          onToolUp?.(toImage(e), e)
        }
      }}
      onDoubleClick={fit}
    >
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`,
          width: size?.w,
          height: size?.h,
        }}
      >
        <canvas
          ref={canvas}
          className={`block ${checker ? 'checker' : ''}`}
          style={{ imageRendering: view.s > 2 ? 'pixelated' : 'auto' }}
        />
        {size && overlay?.(size, view.s)}
      </div>
      {error && <div className="absolute inset-0 grid place-items-center text-body text-danger">{error}</div>}
    </div>
  )
}
