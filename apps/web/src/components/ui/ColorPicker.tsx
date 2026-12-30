/** The one colour control: a swatch that opens a picker (saturation/value square, hue, opacity, hex, eyedropper and
 *  recent colours). It applies while you pick and reports onDone when the picker closes, so a pick is one undo step. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Pipette } from 'lucide-react'
import clsx from 'clsx'
import { IconButton } from './buttons'
import { parseColor, toHex, type RGBA } from '../../leafer/vector/paint'

interface HSV {
  h: number
  s: number
  v: number
}

function toHsv({ r, g, b }: RGBA): HSV {
  const [R, G, B] = [r / 255, g / 255, b / 255]
  const max = Math.max(R, G, B)
  const d = max - Math.min(R, G, B)
  let h = 0
  if (d) h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max }
}

function toRgb({ h, s, v }: HSV): Omit<RGBA, 'a'> {
  const f = (n: number) => {
    const k = (n + h / 60) % 6
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))))
  }
  return { r: f(5), g: f(3), b: f(1) }
}

const RECENT_KEY = 'artex.recentColors'
const readRecent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
  } catch {
    return []
  }
}
const pushRecent = (c: string) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([c, ...readRecent().filter((x) => x !== c)].slice(0, 10)))
  } catch {
    /* no storage */
  }
}

const css = (c: RGBA) => `rgba(${c.r},${c.g},${c.b},${c.a})` // ui-allow: the user's chosen colour

/** Drag inside an element: calls back with the pointer's place in it, 0–1 on each axis. */
function useDrag(onMove: (x: number, y: number) => void) {
  return (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const el = e.currentTarget
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* not a live pointer */
    }
    const at = (ev: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect()
      onMove(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height)))
    }
    at(e)
    const move = (ev: PointerEvent) => at(ev)
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }
}

/** `inset`: an 18 px swatch nearly flush inside a 24 px field box (2 px in from its border all round, its corners
 *  following the box's), not a 24 px swatch of its own. */
export function ColorPicker(props: { value: string; alpha?: boolean; inset?: boolean; title?: string; className?: string; onChange: (c: string) => void; onDone?: () => void }) {
  const { value, alpha = true, inset, title = 'Colour', className, onChange, onDone } = props
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ x: 0, y: 0 })
  // Inside a dialog the panel goes over it, not under.
  const [inDialog, setInDialog] = useState(false)
  const c = parseColor(value) ?? { r: 0, g: 0, b: 0, a: 1 }
  // Hue is kept apart so it survives greys and black, where the colour alone loses it.
  const [hsv, setHsv] = useState<HSV>(() => toHsv(c))
  const [hex, setHex] = useState<string | null>(null)
  const changed = useRef(false)
  const done = useRef(onDone)
  done.current = onDone

  useEffect(() => {
    const now = toHsv(c)
    const same = toHex({ ...toRgb(hsv), a: c.a }) === toHex(c)
    if (!same) setHsv(now)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  const close = () => {
    setOpen(false)
    if (changed.current) {
      pushRecent(value)
      done.current?.()
    }
    changed.current = false
  }
  const closeRef = useRef(close)
  closeRef.current = close

  useLayoutEffect(() => {
    if (!open || !btn.current) return
    const r = btn.current.getBoundingClientRect()
    const W = 216
    const H = alpha ? 300 : 280
    let x = r.left
    let y = r.bottom + 6
    if (x + W > innerWidth - 8) x = Math.max(8, r.right - W)
    if (y + H > innerHeight - 8) y = Math.max(8, r.top - H - 6)
    setAt({ x, y })
    setInDialog(!!btn.current.closest('[aria-modal="true"]'))
  }, [open, alpha])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) closeRef.current()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      closeRef.current()
    }
    addEventListener('pointerdown', onDown, true)
    addEventListener('keydown', onKey, true)
    return () => {
      removeEventListener('pointerdown', onDown, true)
      removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const emit = (next: HSV, a = c.a) => {
    setHsv(next)
    setHex(null)
    changed.current = true
    onChange(toHex({ ...toRgb(next), a }))
  }
  const set = (rgba: RGBA) => {
    setHsv(toHsv(rgba))
    setHex(null)
    changed.current = true
    onChange(toHex(rgba))
  }
  const dragSV = useDrag((x, y) => emit({ ...hsv, s: x, v: 1 - y }))
  const dragH = useDrag((x) => emit({ ...hsv, h: Math.min(359.9, x * 360) }))
  const dragA = useDrag((x) => emit(hsv, Math.round(x * 100) / 100))
  const pure = toRgb({ h: hsv.h, s: 1, v: 1 })
  const opaque = { ...c, a: 1 }
  const eyedrop = 'EyeDropper' in window
  const pick = async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const r = await new (window as any).EyeDropper().open()
      const p = parseColor(r.sRGBHex)
      if (p) set({ ...p, a: c.a })
    } catch {
      /* cancelled */
    }
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        title={title}
        aria-label={title}
        onClick={() => (open ? close() : setOpen(true))}
        className={clsx('checker relative shrink-0 overflow-hidden border border-line-strong', inset ? 'size-4.5 rounded-inner' : 'size-6 rounded-field', open && 'ring-1 ring-sel', className)}
      >
        <span className="absolute inset-0" style={{ background: css(c) }} />
      </button>
      {open &&
        createPortal(
          <div
            ref={pop}
            className={clsx('fixed material-pop flex w-[216px] flex-col gap-2 p-3', inDialog ? 'z-(--z-modal-popover)' : 'z-(--z-popover)')}
            style={{ left: at.x, top: at.y }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="relative h-32 cursor-crosshair rounded-field" style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, rgb(${pure.r},${pure.g},${pure.b}))` }} onPointerDown={dragSV}>{/* ui-allow: colour-picker gradient */}
              <span className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-pop" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />{/* ui-allow: white handle on the colour field */}
            </div>
            <div className="relative h-2.5 cursor-pointer rounded-full" style={{ background: 'linear-gradient(to right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)' }} onPointerDown={dragH}>{/* ui-allow: hue strip gradient */}
              <span className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-pop" style={{ left: `${(hsv.h / 360) * 100}%` }} />{/* ui-allow: white handle on the hue strip */}
            </div>
            {alpha && (
              <div className="checker relative h-2.5 cursor-pointer rounded-full" onPointerDown={dragA}>
                <span className="absolute inset-0 rounded-full" style={{ background: `linear-gradient(to right, transparent, ${css(opaque)})` }} />
                <span className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-pop" style={{ left: `${c.a * 100}%` }} />{/* ui-allow: white handle on the alpha strip */}
              </div>
            )}
            <div className="flex items-center gap-1">
              <input
                className="h-6 min-w-0 flex-1 rounded-field bg-control px-2 font-mono text-caption uppercase text-fg outline-none transition focus:ring-3 focus:ring-sel/30"
                value={hex ?? toHex(opaque).slice(1)}
                onChange={(e) => {
                  setHex(e.target.value)
                  const p = parseColor('#' + e.target.value.replace(/^#/, ''))
                  if (p && /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(e.target.value)) set({ ...p, a: c.a })
                }}
                onBlur={() => setHex(null)}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur()
                }}
                aria-label="Hex"
              />
              {alpha && <span className="w-9 text-right text-caption tabular-nums text-fg-muted">{Math.round(c.a * 100)}%</span>}
              {eyedrop && (
                <IconButton size="sm" icon={Pipette} label="Pick a colour from the screen" onClick={() => void pick()} />
              )}
            </div>
            <Recent onPick={(p) => set({ ...p, a: alpha ? p.a : 1 })} />
          </div>,
          document.body,
        )}
    </>
  )
}

function Recent({ onPick }: { onPick: (c: RGBA) => void }) {
  const [list] = useState(readRecent)
  if (!list.length) return null
  return (
    <div className="flex flex-wrap gap-1 border-t border-line pt-2">
      {list.map((v) => {
        const p = parseColor(v)
        if (!p) return null
        return (
          <button key={v} type="button" title={v} aria-label={v} onClick={() => onPick(p)} className="checker relative size-4 overflow-hidden rounded-xs border border-line-strong">
            <span className="absolute inset-0" style={{ background: css(p) }} />
          </button>
        )
      })}
    </div>
  )
}
