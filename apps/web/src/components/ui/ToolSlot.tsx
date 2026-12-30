/** One slot of a tool strip: a family of tools behind one button (docs/ui-redesign.md §3.2). The button shows the
 *  family's last used tool; hovering it, a long press or the corner triangle opens a flyout with the family's tools and
 *  their keys. */
import { useEffect, useRef, useState, type ComponentType } from 'react'
import clsx from 'clsx'
import { usePopover } from '../usePopover'

type Icon = ComponentType<{ className?: string }>

export interface SlotTool<T extends string = string> {
  id: T
  icon: Icon
  name: string
  /** The key as people read it ("P", "Shift+P"). */
  keys?: string
  /** What it does, after the name in the tooltip. */
  hint?: string
  disabled?: boolean
}

const LONG_PRESS = 300
/** Resting the mouse on a slot opens its flyout; leaving slot and flyout closes it, after time to cross the gap. */
const HOVER_OPEN = 250
const HOVER_CLOSE = 200

const tip = (t: SlotTool) => `${t.name}${t.hint ? `: ${t.hint}` : ''}${t.keys ? ` (${t.keys})` : ''}`

/** `tools` is the family, `shown` the one on the button, `on` whether the active tool is in this family, `tone` a text
 *  colour class for the icons (Annotate's note colour). */
export function ToolSlot<T extends string>(props: { tools: SlotTool<T>[]; shown: T; on: boolean; onPick: (id: T) => void; label?: string; tone?: string }) {
  const { tools, shown, on, onPick, label, tone } = props
  const [open, setOpen] = useState(false)
  const root = usePopover(open, () => setOpen(false))
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longPressed = useRef(false)
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverAfter = (ms: number, to: boolean) => {
    if (hover.current) clearTimeout(hover.current)
    hover.current = setTimeout(() => setOpen(to), ms)
  }
  useEffect(() => () => void (hover.current && clearTimeout(hover.current)), [])
  const cur = tools.find((t) => t.id === shown) ?? tools[0]
  const many = tools.length > 1
  const stop = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }
  const I = cur.icon
  return (
    <div
      ref={root}
      className="relative"
      onPointerEnter={(e) => many && e.pointerType === 'mouse' && hoverAfter(open ? 0 : HOVER_OPEN, true)}
      onPointerLeave={(e) => many && e.pointerType === 'mouse' && hoverAfter(HOVER_CLOSE, false)}
    >
      <button
        type="button"
        title={tip(cur)}
        aria-label={tip(cur)}
        aria-pressed={on}
        aria-haspopup={many ? 'menu' : undefined}
        aria-expanded={many ? open : undefined}
        disabled={cur.disabled}
        data-slot={label ?? cur.id}
        onPointerDown={(e) => {
          longPressed.current = false
          if (!many || e.button !== 0) return
          stop()
          timer.current = setTimeout(() => {
            longPressed.current = true
            setOpen(true)
          }, LONG_PRESS)
        }}
        onPointerUp={stop}
        onPointerLeave={stop}
        onContextMenu={(e) => {
          if (!many) return
          e.preventDefault()
          setOpen(true)
        }}
        onClick={() => {
          if (longPressed.current) return
          if (hover.current) clearTimeout(hover.current)
          setOpen(false)
          onPick(cur.id)
        }}
        className={clsx(
          'grid size-8 shrink-0 place-items-center rounded-btn transition disabled:opacity-40',
          on ? 'bg-control-on text-fg' : 'text-fg-muted hover:bg-hover hover:text-fg active:bg-press',
        )}
      >
        <I className={clsx('size-4', tone)} />
      </button>
      {many && (
        <button
          type="button"
          tabIndex={-1}
          title={`More ${label ?? 'tools'}`}
          aria-label={`More ${label ?? 'tools'}`}
          onClick={() => setOpen((o) => !o)}
          className="group absolute bottom-0 right-0 grid size-3 place-items-end p-0.5"
        >
          <span className={clsx('size-0 border-b-[4px] border-l-[4px] border-l-transparent transition', open ? 'border-b-fg' : 'border-b-fg-faint group-hover:border-b-fg')} />
        </button>
      )}
      {open && (
        <div role="menu" className="absolute left-full top-0 z-(--z-popover) menu ml-2 min-w-44">
          {tools.map((t) => (
            <button
              key={t.id}
              type="button"
              role="menuitemradio"
              aria-checked={t.id === shown}
              disabled={t.disabled}
              title={t.hint}
              onClick={() => {
                setOpen(false)
                onPick(t.id)
              }}
              className={clsx(
                'flex h-7 w-full items-center gap-2 rounded-inner px-2 text-callout transition disabled:pointer-events-none disabled:opacity-40',
                t.id === shown && on ? 'bg-control-on text-fg' : 'text-fg-2 hover:bg-sel hover:text-on-accent',
              )}
            >
              <t.icon className={clsx('size-4 shrink-0', tone)} />
              <span className="flex-1 whitespace-nowrap text-left">{t.name}</span>
              {t.keys && <span className="pl-3 text-caption text-fg-faint">{t.keys}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
