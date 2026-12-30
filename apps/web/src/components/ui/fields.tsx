/** Number and slider fields and folding sections: the shared inputs for panels. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import clsx from 'clsx'

const clamp = (v: number, min?: number, max?: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, v))

/** Digits to show for a step (0.5 → 1, 0.01 → 2). */
const digits = (n: number) => (String(n).split('.')[1] ?? '').length

/** A number value, the one way numbers are set in panels and bars. At rest it is plain underlined text. Press and drag
 *  sideways to scrub it like an invisible slider; a press without a drag turns it into a box to type in, with a slider
 *  under it when it has a range. While typing: ↑ ↓ step by `step`, Shift by a tenth, Ctrl by ten; Enter or a click
 *  elsewhere applies, Esc puts back the value it had. Scrubbing takes the same Shift / Ctrl. It applies as it changes and
 *  reports onDone when an edit ends (so each edit can be one undo step). `scale` shows the value multiplied (a 0–1
 *  opacity as 0–100 with unit "%"); `step`, `min` and `max` are in the value's own units. */
export function NumberField(props: {
  label?: ReactNode
  title?: string
  value: number | null
  min?: number
  max?: number
  step?: number
  scale?: number
  unit?: string
  disabled?: boolean
  width?: 'sm' | 'md'
  /** One part of a .field-box, with its label inside (property panels: components/PropGrid.tsx). */
  boxed?: boolean
  className?: string
  onChange: (v: number) => void
  onDone?: () => void
}) {
  const { label, title, value, min, max, step = 1, scale = 1, unit, disabled, width = 'md', boxed, className, onChange, onDone } = props
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const start = useRef<number | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const ranged = Number.isFinite(min) && Number.isFinite(max)
  const places = Math.max(digits(step * scale), 0)
  const show = (v: number) => String(+(v * scale).toFixed(places + 1))
  const set = (v: number) => onChange(clamp(+v.toFixed(6), min, max))
  // A drag outlives the render it started in: it calls the latest callbacks.
  const live = useRef({ set, onDone })
  live.current = { set, onDone }
  const nudge = (e: React.KeyboardEvent, from: number) => {
    const k = e.shiftKey ? 0.1 : e.ctrlKey || e.metaKey ? 10 : 1
    e.preventDefault()
    const v = clamp(+(from + (e.key === 'ArrowUp' ? 1 : -1) * step * k).toFixed(6), min, max)
    onChange(v)
    return v
  }

  const open = useRef(false)
  const finish = (apply: boolean) => {
    if (!open.current) return
    open.current = false
    if (apply) {
      const v = parseFloat(text)
      if (Number.isFinite(v) && v / scale !== value) set(v / scale)
    } else if (start.current !== null && start.current !== value) onChange(start.current)
    setEditing(false)
    onDone?.()
  }
  const edit = () => {
    if (disabled) return
    start.current = value
    setText(value === null ? '' : show(value))
    open.current = true
    setEditing(true)
  }
  // The slider opens to the right, or to the left when that would leave the panel it sits in.
  const [flip, setFlip] = useState(false)
  useLayoutEffect(() => {
    if (!editing || !box.current) return
    const r = box.current.getBoundingClientRect()
    const clip = box.current.closest('.overflow-auto, .overflow-y-auto, .overflow-x-auto, .overflow-hidden')?.getBoundingClientRect()
    setFlip(r.left + 176 > Math.min(clip?.right ?? innerWidth, innerWidth) - 4)
  }, [editing])
  useEffect(() => {
    if (!editing) return
    input.current?.focus()
    input.current?.select()
  }, [editing])
  // A press outside (not on the slider) ends the edit.
  const done = useRef(finish)
  done.current = finish
  useEffect(() => {
    if (!editing) return
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && done.current(true)
    addEventListener('pointerdown', away, true)
    return () => removeEventListener('pointerdown', away, true)
  }, [editing])

  // Press: drag to scrub, or release without moving to edit.
  const press = (e: React.PointerEvent) => {
    if (disabled || e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget as HTMLElement
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* not a live pointer */
    }
    const x0 = e.clientX
    const v0 = value ?? min ?? 0
    let moved = false
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0
      if (!moved && Math.abs(dx) < 3) return
      moved = true
      const k = ev.shiftKey ? 0.1 : ev.ctrlKey || ev.metaKey ? 10 : 1
      live.current.set(v0 + Math.round(dx / 2) * step * k)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      if (moved) live.current.onDone?.()
      else edit()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  const w = width === 'sm' ? 'w-11' : 'w-14'
  return (
    <div ref={box} className={clsx('relative text-fg-muted', boxed ? 'flex min-w-0 items-center gap-1 px-2' : 'inline-flex h-6 shrink-0 items-center gap-1 text-callout', disabled && 'opacity-40', className)} title={title}>
      {label !== undefined && label !== '' && (
        <span className={clsx('select-none', boxed && 'inline-flex items-center', !disabled && 'cursor-ew-resize')} onPointerDown={press}>
          {label}
        </span>
      )}
      {editing ? (
        <input
          ref={input}
          className={clsx(
            boxed ? 'h-5 min-w-0 flex-1 bg-transparent text-fg tabular-nums outline-none' : clsx('h-6 rounded-field border border-sel/70 bg-raised px-1 text-right text-fg tabular-nums ring-3 ring-sel/30 outline-none', w),
          )}
          value={text}
          inputMode="decimal"
          onChange={(e) => {
            setText(e.target.value)
            const v = parseFloat(e.target.value)
            if (Number.isFinite(v)) set(v / scale)
          }}
          onBlur={(e) => !box.current?.contains(e.relatedTarget as Node) && finish(true)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') setText(show(nudge(e, parseFloat(text) / scale || value || 0)))
            if (e.key === 'Enter') input.current?.blur()
            if (e.key === 'Escape') finish(false)
          }}
        />
      ) : (
        <button
          type="button"
          disabled={disabled}
          className={clsx(
            'select-none text-left text-fg-2 tabular-nums transition hover:text-fg focus-visible:text-fg',
            boxed ? 'h-5 min-w-0 flex-1 truncate focus-visible:outline-none' : 'h-6 underline decoration-fg-faint decoration-dotted underline-offset-4 hover:decoration-fg-muted',
            !disabled && 'cursor-ew-resize',
          )}
          onPointerDown={press}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') (nudge(e, value ?? 0), onDone?.())
            if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), edit())
          }}
        >
          {value === null ? <span className="text-fg-faint">Mixed</span> : show(value)}
          {unit && value !== null && <span className="text-fg-faint">{unit}</span>}
        </button>
      )}
      {editing && unit && <span className="text-fg-faint">{unit}</span>}
      {editing && ranged && (
        <div className={clsx('popover absolute top-full z-(--z-popover) mt-1 w-44 p-2', flip ? 'right-0' : 'left-0')}>
          <input
            type="range"
            className="w-full"
            min={min}
            max={max}
            step={step / 10}
            value={value ?? min}
            tabIndex={-1}
            aria-label={typeof label === 'string' ? label : title}
            onChange={(e) => {
              const v = Number(e.target.value)
              onChange(v)
              setText(show(v))
            }}
            onPointerUp={() => input.current?.focus()}
          />
        </div>
      )}
    </div>
  )
}

/** A labelled slider with its value on the right. */
export function SliderField(props: { label: string; value: number; min: number; max: number; step?: number; format?: (v: number) => string; title?: string; onChange: (v: number) => void }) {
  const { label, value, min, max, step = 1, format, title, onChange } = props
  return (
    <label className="flex flex-col text-caption text-fg-faint" title={title}>
      <span className="flex justify-between">
        {label}
        <span className="tabular-nums text-fg-2">{format ? format(value) : value}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  )
}

const FOLD_KEY = 'artex.folds'
const readFolds = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(FOLD_KEY) ?? '{}')
  } catch {
    return {}
  }
}

const OPEN_SECTION = 'artex:open-section'

/** Unfold a section (remembered, like a click on its header) and scroll it into view, for a button elsewhere that leads
 *  to it ("Brush settings"). A section that isn't showing yet opens unfolded when it mounts. */
export function openSection(id: string) {
  try {
    localStorage.setItem(FOLD_KEY, JSON.stringify({ ...readFolds(), [id]: true }))
  } catch {
    /* no storage */
  }
  dispatchEvent(new CustomEvent(OPEN_SECTION, { detail: id }))
  setTimeout(() => document.querySelector(`[data-section="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 50)
}

/** A panel section with a header that folds it. With an id, open/closed is remembered in this browser. Actions sit on
 *  the right of the header (a + to add, for instance). A flush section's rows run to the panel's edges. */
export function Section(props: { title: ReactNode; id?: string; defaultOpen?: boolean; actions?: ReactNode; flush?: boolean; className?: string; children: ReactNode }) {
  const { title, id, defaultOpen = true, actions, flush, className, children } = props
  const [open, setOpen] = useState(() => (id ? (readFolds()[id] ?? defaultOpen) : defaultOpen))
  const toggle = () => {
    const v = !open
    setOpen(v)
    if (!id) return
    try {
      localStorage.setItem(FOLD_KEY, JSON.stringify({ ...readFolds(), [id]: v }))
    } catch {
      /* no storage: it just isn't remembered */
    }
  }
  useEffect(() => {
    if (!id) return
    const on = (e: Event) => (e as CustomEvent<string>).detail === id && setOpen(true)
    addEventListener(OPEN_SECTION, on)
    return () => removeEventListener(OPEN_SECTION, on)
  }, [id])
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <section className={clsx('border-b border-line', className)} data-section={id}>
      <div className="flex h-8 items-center gap-1 pr-2 pl-3">
        <button type="button" className="flex flex-1 items-center gap-1 text-left text-caption font-semibold text-fg-2 transition hover:text-fg" aria-expanded={open} onClick={toggle}>
          <Chevron className="size-3 text-fg-faint" />
          {title}
        </button>
        {actions}
      </div>
      {open && <div className={flush ? 'pb-1' : 'px-3 pb-3'}>{children}</div>}
    </section>
  )
}
